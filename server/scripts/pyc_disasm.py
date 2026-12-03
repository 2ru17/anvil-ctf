#!/usr/bin/env python3
"""Safe static .pyc bytecode disassembler for anvil-ctf.

Parses .pyc header fields, unmarshals code objects, and runs dis.dis() without
ever executing, importing, or evaluating untrusted bytecode.
"""

from __future__ import annotations

import dis
import io
import json
import marshal
import os
import struct
import sys
import time
import types
from typing import Any

MAX_PYC_BYTES = 5 * 1024 * 1024
MAX_DIS_CHARS = 128 * 1024

# Subset of CPython magic numbers mapped to version labels and header sizes
MAGIC_VERSIONS: dict[int, tuple[str, int]] = {
    3131: ("Python 2.7", 8),
    3230: ("Python 3.3", 12),
    3310: ("Python 3.4", 12),
    3350: ("Python 3.5", 12),
    3379: ("Python 3.6", 12),
    3394: ("Python 3.7", 16),
    3413: ("Python 3.8", 16),
    3425: ("Python 3.9", 16),
    3439: ("Python 3.10", 16),
    3495: ("Python 3.11", 16),
    3531: ("Python 3.12", 16),
    3571: ("Python 3.13", 16),
    3627: ("Python 3.14", 16),
}


def identify_magic(magic_num: int) -> tuple[str, int]:
    if magic_num in MAGIC_VERSIONS:
        return MAGIC_VERSIONS[magic_num]
    if 3390 <= magic_num <= 3700:
        return (f"Python 3.x (magic {magic_num})", 16)
    if 3200 <= magic_num < 3390:
        return (f"Python 3.3-3.6 (magic {magic_num})", 12)
    return (f"Unknown Python magic {magic_num}", 16)


def collect_code_metadata(root: types.CodeType) -> dict[str, Any]:
    constants: list[str] = []
    names: list[str] = []
    varnames: list[str] = []
    freevars: list[str] = []
    code_objects: list[dict[str, Any]] = []

    seen_consts: set[str] = set()
    seen_names: set[str] = set()
    seen_vars: set[str] = set()
    seen_free: set[str] = set()

    stack: list[tuple[types.CodeType, int]] = [(root, 0)]
    visited = 0

    while stack and visited < 200:
        co, depth = stack.pop()
        visited += 1
        code_objects.append({
            "name": co.co_name,
            "filename": co.co_filename,
            "firstLine": co.co_firstlineno,
            "argCount": co.co_argcount,
            "depth": depth,
        })

        for nm in co.co_names:
            if nm not in seen_names and len(names) < 300:
                seen_names.add(nm)
                names.append(nm)
        for vn in co.co_varnames:
            if vn not in seen_vars and len(varnames) < 300:
                seen_vars.add(vn)
                varnames.append(vn)
        for fv in getattr(co, "co_freevars", ()):
            if fv not in seen_free and len(freevars) < 150:
                seen_free.add(fv)
                freevars.append(fv)

        for const in co.co_consts:
            if isinstance(const, types.CodeType):
                if depth < 12:
                    stack.append((const, depth + 1))
                continue
            if const is None:
                continue
            if isinstance(const, bytes):
                rendered = f"b{const[:200]!r}"
            elif isinstance(const, str):
                rendered = const[:512]
            elif isinstance(const, (int, float, bool)):
                rendered = repr(const)
            else:
                rendered = repr(const)[:200]
            if rendered and rendered not in seen_consts and len(constants) < 400:
                seen_consts.add(rendered)
                constants.append(rendered)

    return {
        "codeObjects": code_objects,
        "constants": constants,
        "names": names,
        "varnames": varnames,
        "freevars": freevars,
    }


def inspect_pyc(file_path: str) -> dict[str, Any]:
    size = os.path.getsize(file_path)
    if size > MAX_PYC_BYTES:
        raise ValueError(f".pyc file exceeds 5 MB safety limit ({size} bytes)")
    if size < 12:
        raise ValueError("File is too small to be a valid .pyc bytecode file")

    with open(file_path, "rb") as f:
        raw = f.read(MAX_PYC_BYTES + 1)
    if len(raw) > MAX_PYC_BYTES:
        raise ValueError(".pyc file exceeds 5 MB safety limit")

    magic_num, crlf = struct.unpack("<HH", raw[:4])
    version_label, header_size = identify_magic(magic_num)
    if crlf != 0x0A0D:
        raise ValueError("Missing 0x0d 0x0a CRLF marker in .pyc header")
    if len(raw) <= header_size:
        raise ValueError(".pyc file truncated inside header")

    header_info: dict[str, Any] = {
        "magicNumber": magic_num,
        "magicHex": raw[:4].hex(),
        "versionGuess": version_label,
        "hostPython": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "headerSize": header_size,
    }

    if header_size == 16:
        flags = struct.unpack("<I", raw[4:8])[0]
        header_info["bitfield"] = flags
        if flags & 0x1:
            header_info["mode"] = "hash-based"
            header_info["sourceHash"] = raw[8:16].hex()
        else:
            mtime, src_size = struct.unpack("<II", raw[8:16])
            header_info["mode"] = "timestamp-based"
            header_info["mtime"] = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(mtime))
            header_info["sourceSize"] = src_size
    elif header_size == 12:
        mtime, src_size = struct.unpack("<II", raw[4:12])
        header_info["mode"] = "timestamp-based"
        header_info["mtime"] = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(mtime))
        header_info["sourceSize"] = src_size
    else:
        mtime = struct.unpack("<I", raw[4:8])[0]
        header_info["mode"] = "legacy-timestamp"
        header_info["mtime"] = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(mtime))

    sys.setrecursionlimit(250)
    payload = raw[header_size:]
    try:
        code_obj = marshal.loads(payload)
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": True,
            "disassembled": False,
            "header": header_info,
            "error": (
                f"marshal.loads failed ({exc}). The .pyc may target {version_label} while host "
                f"runtime is Python {header_info['hostPython']}."
            ),
            "codeObjects": [],
            "constants": [],
            "names": [],
            "varnames": [],
            "freevars": [],
            "disassembly": "",
        }

    if not isinstance(code_obj, types.CodeType):
        return {
            "ok": True,
            "disassembled": False,
            "header": header_info,
            "error": f"Unmarshaled root object is {type(code_obj).__name__}, expected code object",
            "codeObjects": [],
            "constants": [],
            "names": [],
            "varnames": [],
            "freevars": [],
            "disassembly": "",
        }

    meta = collect_code_metadata(code_obj)
    buf = io.StringIO()
    try:
        dis.dis(code_obj, file=buf)
    except Exception as exc:  # noqa: BLE001
        buf.write(f"\n[disassembly stopped: {exc}]\n")

    dis_text = buf.getvalue()
    truncated = len(dis_text) > MAX_DIS_CHARS
    if truncated:
        dis_text = dis_text[:MAX_DIS_CHARS] + "\n... [disassembly truncated]"

    return {
        "ok": True,
        "disassembled": True,
        "header": header_info,
        "codeObjects": meta["codeObjects"],
        "constants": meta["constants"],
        "names": meta["names"],
        "varnames": meta["varnames"],
        "freevars": meta["freevars"],
        "disassembly": dis_text,
        "truncated": truncated,
    }


def main() -> int:
    try:
        raw = sys.stdin.read(65_536)
        payload = json.loads(raw) if raw.strip() else {}
        file_path = str(payload.get("filePath") or "").strip()
        if not file_path:
            raise ValueError("Field 'filePath' is required")
        result = inspect_pyc(file_path)
        sys.stdout.write(json.dumps(result))
        return 0
    except Exception as exc:  # noqa: BLE001
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
