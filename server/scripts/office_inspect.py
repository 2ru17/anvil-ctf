#!/usr/bin/env python3
"""Read-only OOXML (.docx/.xlsx/.pptx) and OpenDocument (.odt) inspector for anvil-ctf.

Parses container ZIP entries, metadata, comments, tracked changes, embedded media,
and static VBA macro strings without executing macros or resolving XML external entities.
"""

from __future__ import annotations

import base64
import json
import os
import re
import sys
import xml.dom.minidom
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

MAX_ENTRIES = 500
MAX_XML_BYTES = 5 * 1024 * 1024
MAX_EXTRACT_BYTES = 16 * 1024 * 1024
MAX_TOTAL_READ_BYTES = 24 * 1024 * 1024

DOCTYPE_RE = re.compile(rb"<!DOCTYPE\b[^[>]*(?:\[[^\]]*\])?\s*>", re.IGNORECASE | re.DOTALL)
ENTITY_RE = re.compile(rb"<!ENTITY\b[^>]*>", re.IGNORECASE | re.DOTALL)
CUSTOM_ENTITY_REF_RE = re.compile(rb"&(?!(?:amp|lt|gt|quot|apos|#x?[0-9a-fA-F]+);)([A-Za-z_][\w.-]*);")
ASCII_STR_RE = re.compile(rb"[\x20-\x7e]{5,180}")
UTF16LE_STR_RE = re.compile(rb"(?:[\x20-\x7e]\x00){5,120}")
MACRO_KEYWORDS = (
    "Shell",
    "WScript",
    "CreateObject",
    "PowerShell",
    "cmd.exe",
    "URLDownloadToFile",
    "AutoOpen",
    "Document_Open",
    "Workbook_Open",
    "Chr(",
    "ChrW(",
    "Base64",
    "Environ",
)


def strip_dtd(raw: bytes) -> bytes:
    cleaned = DOCTYPE_RE.sub(b"", raw)
    cleaned = ENTITY_RE.sub(b"", cleaned)
    return CUSTOM_ENTITY_REF_RE.sub(rb"[entity:\1]", cleaned)


def safe_parse_xml(raw: bytes) -> ET.Element | None:
    cleaned = strip_dtd(raw)
    try:
        return ET.fromstring(cleaned)
    except ET.ParseError:
        return None


def local_name(tag: str) -> str:
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def detect_format(names: list[str]) -> str:
    name_set = set(names)
    if any(n.startswith("word/") for n in name_set):
        return "docx"
    if any(n.startswith("xl/") for n in name_set):
        return "xlsx"
    if any(n.startswith("ppt/") for n in name_set):
        return "pptx"
    if "content.xml" in name_set or "meta.xml" in name_set:
        return "odt"
    return "zip-doc"


def categorize_entry(path_str: str) -> str:
    low = path_str.lower()
    if "vbaproject" in low or low.startswith("basic/") or low.endswith(".bas") or low.endswith(".cls"):
        return "macro"
    if "/media/" in low or low.startswith("pictures/") or "/embeddings/" in low or low.startswith("objectreplacements/"):
        return "media"
    if "comment" in low:
        return "comments"
    if low.startswith("docprops/") or low == "meta.xml":
        return "metadata"
    if low.endswith(".xml") or low.endswith(".rels"):
        return "xml"
    return "other"


def decompress_ms_ovba_chunk(data: bytes) -> list[str]:
    """Scan compressed VBA module streams (MS-OVBA RLE) and return printable strings."""
    snippets: list[str] = []
    seen: set[str] = set()
    # Look for MS-OVBA signature byte 0x01 followed by chunk header (bit 12..15 == 0xB)
    i = 0
    limit = min(len(data), 1024 * 1024)
    while i + 3 < limit and len(snippets) < 40:
        if data[i] == 0x01 and (data[i + 2] & 0xF0) == 0xB0:
            header = int.from_bytes(data[i + 1 : i + 3], "little")
            chunk_size = (header & 0x0FFF) + 3
            end = min(limit, i + 1 + chunk_size)
            pos = i + 3
            out = bytearray()
            try:
                while pos < end and len(out) < 65536:
                    flags = data[pos]
                    pos += 1
                    for bit in range(8):
                        if pos >= end:
                            break
                        if (flags & (1 << bit)) == 0:
                            out.append(data[pos])
                            pos += 1
                        else:
                            if pos + 1 >= end:
                                pos = end
                                break
                            token = int.from_bytes(data[pos : pos + 2], "little")
                            pos += 2
                            decompressed_len = len(out)
                            bit_count = 4
                            while (1 << bit_count) < max(16, decompressed_len) and bit_count < 12:
                                bit_count += 1
                            length_mask = (1 << (16 - bit_count)) - 1
                            copy_len = (token & length_mask) + 3
                            copy_off = (token >> (16 - bit_count)) + 1
                            if copy_off <= 0 or copy_off > len(out):
                                break
                            for _ in range(copy_len):
                                out.append(out[-copy_off])
            except Exception:  # noqa: BLE001
                pass
            if out:
                text = out.decode("latin1", errors="ignore")
                for line in text.splitlines():
                    s = line.strip()
                    if len(s) >= 5 and s not in seen and any(ch.isalpha() for ch in s):
                        seen.add(s)
                        snippets.append(s[:240])
                        if len(snippets) >= 40:
                            break
            i += 3
        else:
            i += 1
    return snippets


def extract_macro_strings(raw: bytes, entry_path: str) -> dict[str, Any]:
    strings: list[str] = []
    seen: set[str] = set()

    for m in ASCII_STR_RE.finditer(raw):
        s = m.group(0).decode("ascii", errors="ignore").strip()
        if len(s) >= 5 and s not in seen:
            seen.add(s)
            strings.append(s)
        if len(strings) >= 120:
            break

    for m in UTF16LE_STR_RE.finditer(raw):
        s = m.group(0).decode("utf-16le", errors="ignore").strip()
        if len(s) >= 5 and s not in seen:
            seen.add(s)
            strings.append(s)
        if len(strings) >= 160:
            break

    decompressed = decompress_ms_ovba_chunk(raw)
    corpus = "\n".join(strings + decompressed)
    suspicious = [kw for kw in MACRO_KEYWORDS if kw.lower() in corpus.lower()]

    return {
        "entryPath": entry_path,
        "sizeBytes": len(raw),
        "suspiciousKeywords": suspicious,
        "strings": strings[:100],
        "decompressedSnippets": decompressed[:40],
    }


def inspect_office(file_path: str) -> dict[str, Any]:
    if not zipfile.is_zipfile(file_path):
        raise ValueError("File is not a valid ZIP-based Office/OpenDocument archive")

    with zipfile.ZipFile(file_path, "r") as zf:
        infos = zf.infolist()[:MAX_ENTRIES]
        names = [info.filename for info in infos]
        doc_format = detect_format(names)
        entries = [
            {
                "path": info.filename,
                "sizeBytes": info.file_size,
                "compressedBytes": info.compress_size,
                "category": categorize_entry(info.filename),
            }
            for info in infos
            if not info.is_dir()
        ]

        metadata: dict[str, str] = {}
        comments: list[dict[str, str]] = []
        tracked_changes: list[dict[str, str]] = []
        media: list[dict[str, Any]] = []
        macros: list[dict[str, Any]] = []
        text_chunks: list[str] = []
        total_read = 0

        def read_bounded(info: zipfile.ZipInfo, limit: int) -> bytes | None:
            nonlocal total_read
            if info.file_size > limit or total_read + info.file_size > MAX_TOTAL_READ_BYTES:
                return None
            with zf.open(info, "r") as fp:
                data = fp.read(limit + 1)
            if len(data) > limit:
                return None
            total_read += len(data)
            return data

        for info in infos:
            if info.is_dir():
                continue
            name = info.filename
            cat = categorize_entry(name)

            if cat == "media":
                media.append({"entryPath": name, "sizeBytes": info.file_size})
                continue

            if cat == "macro":
                raw = read_bounded(info, MAX_XML_BYTES)
                if raw is not None:
                    macros.append(extract_macro_strings(raw, name))
                continue

            if not (name.endswith(".xml") or name.endswith(".rels")):
                continue

            raw = read_bounded(info, MAX_XML_BYTES)
            if raw is None:
                continue
            root = safe_parse_xml(raw)
            if root is None:
                continue

            if cat == "metadata":
                for elem in root.iter():
                    tag = local_name(elem.tag)
                    val = (elem.text or "").strip()
                    if not val:
                        continue
                    if tag == "property":
                        prop_name = elem.attrib.get("name", "custom")
                        metadata[f"custom:{prop_name}"] = val
                    elif tag in (
                        "title", "subject", "creator", "keywords", "description",
                        "lastModifiedBy", "created", "modified", "Application",
                        "Company", "Manager", "generator", "initial-creator", "creation-date", "date",
                    ):
                        metadata[tag] = val

            if cat == "comments" or name.endswith("comments.xml"):
                for elem in root.iter():
                    if local_name(elem.tag) in ("comment", "annotation"):
                        author = elem.attrib.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}author") or elem.attrib.get("author", "")
                        date = elem.attrib.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}date") or elem.attrib.get("date", "")
                        txt = " ".join(t.strip() for t in elem.itertext() if t and t.strip())
                        if txt:
                            comments.append({"source": name, "author": author, "date": date, "text": txt[:1024]})

            if name in ("word/document.xml", "content.xml", "xl/workbook.xml") or name.startswith("word/header") or name.startswith("word/footer") or name.startswith("ppt/slides/"):
                for elem in root.iter():
                    lname = local_name(elem.tag)
                    if lname in ("ins", "del", "insertion", "deletion"):
                        author = elem.attrib.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}author", "")
                        date = elem.attrib.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}date", "")
                        txt = " ".join(t.strip() for t in elem.itertext() if t and t.strip())
                        if txt:
                            tracked_changes.append({
                                "type": "insert" if lname in ("ins", "insertion") else "delete",
                                "author": author,
                                "date": date,
                                "text": txt[:1024],
                            })
                    elif lname == "vanish":
                        # Mark hidden text attribute presence
                        pass
                    elif lname == "sheet":
                        state = elem.attrib.get("state", "")
                        sheet_name = elem.attrib.get("name", "")
                        if state in ("hidden", "veryHidden") and sheet_name:
                            tracked_changes.append({
                                "type": "hidden",
                                "author": "",
                                "date": "",
                                "text": f"Hidden worksheet ({state}): {sheet_name}",
                            })
                    elif lname == "annotation":
                        txt = " ".join(t.strip() for t in elem.itertext() if t and t.strip())
                        if txt:
                            comments.append({"source": name, "author": "", "date": "", "text": txt[:1024]})

                # Also capture <w:r> runs with <w:vanish/>
                for run in root.iter():
                    if local_name(run.tag) == "r":
                        has_vanish = any(local_name(ch.tag) == "vanish" for ch in run.iter())
                        if has_vanish:
                            txt = " ".join(t.strip() for t in run.itertext() if t and t.strip())
                            if txt:
                                tracked_changes.append({
                                    "type": "hidden",
                                    "author": "",
                                    "date": "",
                                    "text": f"[vanish text] {txt[:1024]}",
                                })

            if (
                name == "word/document.xml"
                or name == "xl/sharedStrings.xml"
                or name.startswith("ppt/slides/slide")
                or name == "content.xml"
            ):
                extracted = " ".join(t.strip() for t in root.itertext() if t and t.strip())
                if extracted:
                    text_chunks.append(f"[{name}]\n{extracted[:8192]}")

        preview = "\n\n".join(text_chunks)[:32_768]
        return {
            "ok": True,
            "format": doc_format,
            "entryCount": len(entries),
            "entries": entries,
            "metadata": metadata,
            "comments": comments[:100],
            "trackedChanges": tracked_changes[:100],
            "media": media[:100],
            "macros": macros,
            "textPreview": preview,
        }


def read_entry(file_path: str, entry_path: str) -> dict[str, Any]:
    if not zipfile.is_zipfile(file_path):
        raise ValueError("File is not a valid ZIP-based document")
    with zipfile.ZipFile(file_path, "r") as zf:
        if entry_path not in zf.namelist():
            raise ValueError(f"Entry not found in archive: {entry_path}")
        info = zf.getinfo(entry_path)
        if info.is_dir():
            raise ValueError("Selected entry is a directory")
        if info.file_size > MAX_XML_BYTES:
            raise ValueError("Entry exceeds 5 MB XML/text view cap")
        with zf.open(info, "r") as fp:
            raw = fp.read(MAX_XML_BYTES + 1)
        if len(raw) > MAX_XML_BYTES:
            raise ValueError("Entry exceeds 5 MB view cap")

    text = raw.decode("utf-8", errors="replace")
    if entry_path.endswith(".xml") or entry_path.endswith(".rels"):
        try:
            cleaned = strip_dtd(raw)
            parsed = xml.dom.minidom.parseString(cleaned)
            text = parsed.toprettyxml(indent="  ")
        except Exception:  # noqa: BLE001
            pass

    truncated = len(text) > 262_144
    return {
        "ok": True,
        "entryPath": entry_path,
        "sizeBytes": len(raw),
        "content": text[:262_144],
        "truncated": truncated,
    }


def extract_entry(file_path: str, entry_path: str) -> dict[str, Any]:
    if not zipfile.is_zipfile(file_path):
        raise ValueError("File is not a valid ZIP-based document")
    with zipfile.ZipFile(file_path, "r") as zf:
        if entry_path not in zf.namelist():
            raise ValueError(f"Entry not found in archive: {entry_path}")
        info = zf.getinfo(entry_path)
        if info.is_dir():
            raise ValueError("Selected entry is a directory")
        if info.file_size > MAX_EXTRACT_BYTES:
            raise ValueError("Entry exceeds 16 MB extraction cap")
        with zf.open(info, "r") as fp:
            raw = fp.read(MAX_EXTRACT_BYTES + 1)
        if len(raw) > MAX_EXTRACT_BYTES:
            raise ValueError("Entry exceeds 16 MB extraction cap")
    filename = os.path.basename(entry_path.rstrip("/")) or "embedded.bin"
    return {
        "ok": True,
        "filename": filename,
        "sizeBytes": len(raw),
        "base64": base64.b64encode(raw).decode("ascii"),
    }


def main() -> int:
    try:
        raw = sys.stdin.read(65_536)
        payload = json.loads(raw) if raw.strip() else {}
        action = str(payload.get("action") or "inspect").strip()
        file_path = str(payload.get("filePath") or "").strip()
        if not file_path:
            raise ValueError("Field 'filePath' is required")

        if action == "inspect":
            out = inspect_office(file_path)
        elif action == "read-entry":
            entry_path = str(payload.get("entryPath") or "")
            if not entry_path:
                raise ValueError("Field 'entryPath' is required")
            out = read_entry(file_path, entry_path)
        elif action == "extract-entry":
            entry_path = str(payload.get("entryPath") or "")
            if not entry_path:
                raise ValueError("Field 'entryPath' is required")
            out = extract_entry(file_path, entry_path)
        else:
            raise ValueError(f"Unsupported action: {action}")

        sys.stdout.write(json.dumps(out))
        return 0
    except Exception as exc:  # noqa: BLE001
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
