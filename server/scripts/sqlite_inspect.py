#!/usr/bin/env python3
"""Read-only SQLite 3 inspector and forensic search worker for anvil-ctf.

Enforces strictly read-only database access via SQLite URI mode=ro, PRAGMA query_only,
SQL statement validation, sqlite3 authorizer callback, and progress-handler timeout.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import struct
import sys
import time
from pathlib import Path
from typing import Any

SQLITE_MAGIC = b"SQLite format 3\x00"
DEFAULT_FLAG_REGEX = re.compile(r"[A-Za-z][A-Za-z0-9_-]{1,20}\{[^\r\n{}\s]{2,128}\}")
ALLOWED_SQL_FUNCTIONS = {
    "abs",
    "avg",
    "changes",
    "char",
    "coalesce",
    "count",
    "date",
    "datetime",
    "glob",
    "group_concat",
    "hex",
    "ifnull",
    "iif",
    "instr",
    "json",
    "json_array",
    "json_extract",
    "json_object",
    "json_type",
    "julianday",
    "length",
    "like",
    "lower",
    "ltrim",
    "max",
    "min",
    "nullif",
    "printf",
    "quote",
    "replace",
    "round",
    "rtrim",
    "sign",
    "strftime",
    "substr",
    "substring",
    "sum",
    "time",
    "total",
    "trim",
    "typeof",
    "unicode",
    "unixepoch",
    "upper",
}


def quote_ident(name: str) -> str:
    """Safely quote SQLite identifier with double quotes."""
    return '"' + name.replace('"', '""') + '"'


def read_sqlite_header_and_freelist(db_path: str) -> tuple[dict[str, Any], list[str]]:
    """Inspect 100-byte SQLite header and extract ASCII snippets from freelist pages."""
    file_size = os.path.getsize(db_path)
    with open(db_path, "rb") as f:
        header = f.read(100)
        if len(header) < 100 or header[:16] != SQLITE_MAGIC:
            raise ValueError("File is not a valid SQLite 3 database")

        page_size = struct.unpack(">H", header[16:18])[0]
        if page_size == 1:
            page_size = 65536
        total_pages = struct.unpack(">I", header[28:32])[0]
        if total_pages == 0 and page_size > 0:
            total_pages = file_size // page_size
        first_freelist = struct.unpack(">I", header[32:36])[0]
        total_freelist = struct.unpack(">I", header[36:40])[0]
        encoding_code = struct.unpack(">I", header[56:60])[0]
        encoding_map = {1: "UTF-8", 2: "UTF-16le", 3: "UTF-16be"}

        header_info = {
            "fileSize": file_size,
            "pageSize": page_size,
            "totalPages": total_pages,
            "firstFreelistPage": first_freelist,
            "totalFreelistPages": total_freelist,
            "textEncoding": encoding_map.get(encoding_code, f"Unknown ({encoding_code})"),
        }

        snippets: list[str] = []
        seen_snippets: set[str] = set()
        if first_freelist == 0 or page_size < 512 or total_pages == 0:
            return header_info, snippets

        visited_pages: set[int] = set()
        leaf_pages_to_scan: list[int] = []
        trunk_page = first_freelist

        while trunk_page != 0 and len(visited_pages) < 16 and len(leaf_pages_to_scan) < 64:
            if trunk_page in visited_pages or trunk_page > total_pages:
                break
            visited_pages.add(trunk_page)
            offset = (trunk_page - 1) * page_size
            if offset + 8 > file_size:
                break
            f.seek(offset)
            page_data = f.read(page_size)
            if len(page_data) < 8:
                break
            next_trunk = struct.unpack(">I", page_data[0:4])[0]
            leaf_count = struct.unpack(">I", page_data[4:8])[0]
            max_entries = min(leaf_count, (len(page_data) - 8) // 4)
            for idx in range(max_entries):
                leaf_num = struct.unpack(">I", page_data[8 + idx * 4 : 12 + idx * 4])[0]
                if 1 <= leaf_num <= total_pages and leaf_num not in visited_pages:
                    leaf_pages_to_scan.append(leaf_num)
                if len(leaf_pages_to_scan) >= 64:
                    break
            trunk_page = next_trunk

        ascii_re = re.compile(rb"[\x20-\x7e]{6,120}")
        for page_num in leaf_pages_to_scan:
            if len(snippets) >= 100:
                break
            offset = (page_num - 1) * page_size
            if offset + page_size > file_size:
                continue
            f.seek(offset)
            raw_page = f.read(page_size)
            for match in ascii_re.finditer(raw_page):
                text = match.group(0).decode("ascii", errors="ignore").strip()
                if text and text not in seen_snippets:
                    seen_snippets.add(text)
                    snippets.append(text)
                if len(snippets) >= 100:
                    break

        return header_info, snippets


def open_readonly_connection(db_path: str, deadline: float) -> sqlite3.Connection:
    """Open SQLite database strictly in read-only URI mode with query_only pragma."""
    resolved = Path(db_path).resolve()
    base_uri = resolved.as_uri()
    last_exc: Exception | None = None

    for suffix in ("?mode=ro&immutable=1", "?mode=ro"):
        try:
            conn = sqlite3.connect(f"{base_uri}{suffix}", uri=True, timeout=2.0)
            conn.execute("PRAGMA query_only = ON;")

            def progress_check() -> int:
                return 1 if time.monotonic() >= deadline else 0

            conn.set_progress_handler(progress_check, 10_000)
            return conn
        except sqlite3.OperationalError as exc:
            last_exc = exc

    raise sqlite3.OperationalError(f"Failed to open SQLite DB read-only: {last_exc}")


def schema_readonly_authorizer(
    action: int,
    arg1: str | None,
    arg2: str | None,
    _db_name: str | None,
    _trigger_name: str | None,
) -> int:
    """Authorizer for internal schema inspection: SELECT/READ, safe functions, and table_info pragma only."""
    if action == sqlite3.SQLITE_PRAGMA and (arg1 or "").lower() == "table_info":
        return sqlite3.SQLITE_OK
    return readonly_user_authorizer(action, arg1, arg2, _db_name, _trigger_name)


def readonly_user_authorizer(
    action: int,
    arg1: str | None,
    arg2: str | None,
    _db_name: str | None,
    _trigger_name: str | None,
) -> int:
    """Strict SQLite authorizer allowing only SELECT, column READ, and safe scalar/agg functions."""
    if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ):
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_FUNCTION:
        fn_name = (arg2 or arg1 or "").lower()
        if fn_name in ALLOWED_SQL_FUNCTIONS:
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_DENY


def strip_sql_comments_and_validate_select(raw_sql: str) -> str:
    """Validate that user SQL is a single SELECT or WITH statement with no stacked queries."""
    sql = raw_sql.strip()
    if not sql:
        raise ValueError("SQL query is empty")
    if len(sql) > 16_384:
        raise ValueError("SQL query exceeds 16 KB limit")

    # Remove single trailing semicolon
    if sql.endswith(";"):
        sql = sql[:-1].rstrip()
    if not sql:
        raise ValueError("SQL query is empty")

    # Scan tokens outside strings/comments to detect stacked semicolons & first keyword
    i = 0
    n = len(sql)
    first_word_chars: list[str] = []
    collecting_first_word = True
    while i < n:
        ch = sql[i]
        # Line comment --
        if ch == "-" and i + 1 < n and sql[i + 1] == "-":
            newline = sql.find("\n", i + 2)
            i = n if newline == -1 else newline + 1
            continue
        # Block comment /* ... */
        if ch == "/" and i + 1 < n and sql[i + 1] == "*":
            end = sql.find("*/", i + 2)
            if end == -1:
                raise ValueError("Unterminated SQL block comment")
            i = end + 2
            continue
        # Quoted literal/identifier
        if ch in ("'", '"', "`"):
            quote = ch
            i += 1
            while i < n:
                if sql[i] == quote:
                    if i + 1 < n and sql[i + 1] == quote:
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            collecting_first_word = False
            continue
        if ch == ";":
            raise ValueError("Multiple SQL statements separated by ';' are not allowed")

        if collecting_first_word:
            if ch.isspace():
                if first_word_chars:
                    collecting_first_word = False
            elif ch.isalpha() or ch == "_":
                first_word_chars.append(ch)
            else:
                collecting_first_word = False
        i += 1

    first_keyword = "".join(first_word_chars).upper()
    if first_keyword not in ("SELECT", "WITH"):
        raise ValueError("Only read-only SELECT or WITH queries are permitted")

    return sql


def serialize_cell(value: Any) -> Any:
    """Convert SQLite column values into JSON-safe representations."""
    if value is None or isinstance(value, (int, float, bool)):
        return value
    if isinstance(value, bytes):
        ascii_chars = [
            chr(b) if 0x20 <= b <= 0x7E else "."
            for b in value[:96]
        ]
        return {
            "__blob": True,
            "byteLength": len(value),
            "hexPreview": value[:32].hex(),
            "asciiPreview": "".join(ascii_chars),
        }
    text = str(value)
    if len(text) > 8192:
        return f"{text[:8192]}... [truncated {len(text) - 8192} chars]"
    return text


def handle_schema(db_path: str, deadline: float) -> dict[str, Any]:
    """Return SQLite header metadata, tables with row counts/columns, indexes, triggers, freelist."""
    header, freelist_snippets = read_sqlite_header_and_freelist(db_path)
    conn = open_readonly_connection(db_path, deadline)
    try:
        conn.set_authorizer(schema_readonly_authorizer)
        rows = conn.execute(
            "SELECT type, name, tbl_name, sql FROM sqlite_master "
            "WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
        ).fetchall()

        tables: list[dict[str, Any]] = []
        indexes: list[dict[str, Any]] = []
        triggers: list[dict[str, Any]] = []

        for obj_type, name, tbl_name, sql_def in rows:
            if obj_type in ("table", "view"):
                quoted = quote_ident(name)
                col_rows = conn.execute(f"PRAGMA table_info({quoted})").fetchall()
                columns = [
                    {
                        "cid": int(c[0]),
                        "name": str(c[1]),
                        "type": str(c[2] or ""),
                        "notnull": bool(c[3]),
                        "pk": bool(c[5]),
                    }
                    for c in col_rows
                ]
                try:
                    row_count = int(conn.execute(f"SELECT COUNT(*) FROM {quoted}").fetchone()[0])
                except sqlite3.Error:
                    row_count = -1
                tables.append({
                    "name": str(name),
                    "type": str(obj_type),
                    "sql": str(sql_def or ""),
                    "rowCount": row_count,
                    "columns": columns,
                })
            elif obj_type == "index":
                indexes.append({
                    "name": str(name),
                    "table": str(tbl_name),
                    "sql": str(sql_def or ""),
                })
            elif obj_type == "trigger":
                triggers.append({
                    "name": str(name),
                    "table": str(tbl_name),
                    "sql": str(sql_def or ""),
                })

        return {
            "ok": True,
            "header": header,
            "tables": tables,
            "indexes": indexes,
            "triggers": triggers,
            "freelistSnippets": freelist_snippets,
        }
    finally:
        conn.close()


def handle_query(payload: dict[str, Any], db_path: str, deadline: float) -> dict[str, Any]:
    """Execute a strictly read-only SELECT query or table browse with row caps."""
    raw_limit = payload.get("limit", 200)
    raw_offset = payload.get("offset", 0)
    try:
        limit = max(1, min(1000, int(raw_limit)))
        offset = max(0, int(raw_offset))
    except (TypeError, ValueError) as exc:
        raise ValueError("limit and offset must be integers") from exc

    raw_sql = payload.get("sql")
    table_name = payload.get("table")

    conn = open_readonly_connection(db_path, deadline)
    try:
        if isinstance(table_name, str) and table_name.strip() and not (isinstance(raw_sql, str) and raw_sql.strip()):
            clean_table = table_name.strip()
            existing = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?",
                (clean_table,),
            ).fetchone()
            if not existing:
                raise ValueError(f"Unknown table or view: {clean_table}")
            quoted = quote_ident(clean_table)
            conn.set_authorizer(readonly_user_authorizer)
            try:
                cur = conn.execute(
                    f"SELECT rowid AS _rowid, * FROM {quoted} LIMIT ? OFFSET ?",
                    (limit + 1, offset),
                )
            except sqlite3.OperationalError:
                cur = conn.execute(
                    f"SELECT * FROM {quoted} LIMIT ? OFFSET ?",
                    (limit + 1, offset),
                )
            executed_sql = f"SELECT * FROM {quoted} LIMIT {limit} OFFSET {offset}"
        elif isinstance(raw_sql, str) and raw_sql.strip():
            validated_sql = strip_sql_comments_and_validate_select(raw_sql)
            conn.set_authorizer(readonly_user_authorizer)
            cur = conn.execute(validated_sql)
            executed_sql = validated_sql
        else:
            raise ValueError("Provide either 'sql' or 'table'")

        col_names = [desc[0] for desc in (cur.description or [])]
        fetched = cur.fetchmany(limit + 1)
        truncated = len(fetched) > limit
        rows_slice = fetched[:limit]
        serialized_rows = [
            [serialize_cell(cell) for cell in row]
            for row in rows_slice
        ]

        return {
            "ok": True,
            "sql": executed_sql,
            "columns": col_names,
            "rows": serialized_rows,
            "rowCount": len(serialized_rows),
            "truncated": truncated,
            "limit": limit,
        }
    finally:
        conn.close()


def handle_search(payload: dict[str, Any], db_path: str, deadline: float) -> dict[str, Any]:
    """Scan all tables and freelist snippets for flag patterns, keywords, or regexes."""
    mode = str(payload.get("mode") or "flags").strip()
    keyword = str(payload.get("keyword") or "").strip()
    try:
        max_matches = max(1, min(500, int(payload.get("maxMatches", 200))))
    except (TypeError, ValueError) as exc:
        raise ValueError("maxMatches must be an integer") from exc

    if mode == "flags":
        pattern = DEFAULT_FLAG_REGEX
        needle_lower = ""
    elif mode == "keyword":
        if not keyword:
            raise ValueError("Field 'keyword' is required for keyword search")
        pattern = None
        needle_lower = keyword.lower()
    elif mode == "regex":
        if not keyword:
            raise ValueError("Field 'keyword' is required for regex search")
        if len(keyword) > 256:
            raise ValueError("Regex pattern exceeds 256 chars")
        try:
            pattern = re.compile(keyword, re.IGNORECASE)
        except re.error as exc:
            raise ValueError(f"Invalid regex pattern: {exc}") from exc
        needle_lower = ""
    else:
        raise ValueError(f"Unsupported search mode: {mode}")

    _, freelist_snippets = read_sqlite_header_and_freelist(db_path)
    conn = open_readonly_connection(db_path, deadline)
    matches: list[dict[str, Any]] = []
    tables_scanned = 0

    try:
        conn.set_authorizer(schema_readonly_authorizer)
        table_rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') "
            "AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()

        for (tbl_name,) in table_rows:
            if len(matches) >= max_matches or time.monotonic() >= deadline:
                break
            tables_scanned += 1
            quoted = quote_ident(str(tbl_name))
            col_info = conn.execute(f"PRAGMA table_info({quoted})").fetchall()
            col_names = [str(c[1]) for c in col_info]
            if not col_names:
                continue

            try:
                cur = conn.execute(f"SELECT rowid, * FROM {quoted}")
                has_rowid = True
            except sqlite3.OperationalError:
                cur = conn.execute(f"SELECT * FROM {quoted}")
                has_rowid = False

            while len(matches) < max_matches and time.monotonic() < deadline:
                batch = cur.fetchmany(400)
                if not batch:
                    break
                for row_idx, row in enumerate(batch):
                    if len(matches) >= max_matches:
                        break
                    rowid_val = row[0] if has_rowid else row_idx
                    cells = row[1:] if has_rowid else row
                    for col_idx, cell in enumerate(cells):
                        if cell is None:
                            continue
                        if isinstance(cell, bytes):
                            text = cell.decode("utf-8", errors="replace")
                        else:
                            text = str(cell)
                        hit = False
                        if pattern is not None:
                            hit = bool(pattern.search(text))
                        else:
                            hit = needle_lower in text.lower()
                        if hit:
                            preview_parts = []
                            for p_idx, p_val in enumerate(cells[:6]):
                                p_name = col_names[p_idx] if p_idx < len(col_names) else f"c{p_idx}"
                                p_str = (
                                    f"<blob {len(p_val)}B>"
                                    if isinstance(p_val, bytes)
                                    else str(p_val)
                                )
                                if len(p_str) > 80:
                                    p_str = p_str[:80] + "..."
                                preview_parts.append(f"{p_name}={p_str}")
                            matches.append({
                                "source": "table",
                                "table": str(tbl_name),
                                "column": col_names[col_idx] if col_idx < len(col_names) else f"col_{col_idx}",
                                "rowId": rowid_val,
                                "value": text[:1024],
                                "rowPreview": " | ".join(preview_parts),
                            })
                            if len(matches) >= max_matches:
                                break

        for idx, snippet in enumerate(freelist_snippets):
            if len(matches) >= max_matches:
                break
            hit = bool(pattern.search(snippet)) if pattern is not None else (needle_lower in snippet.lower())
            if hit:
                matches.append({
                    "source": "freelist",
                    "table": "[freelist]",
                    "column": "unallocated",
                    "rowId": idx,
                    "value": snippet,
                    "rowPreview": snippet,
                })

        return {
            "ok": True,
            "mode": mode,
            "tablesScanned": tables_scanned,
            "matchCount": len(matches),
            "truncated": len(matches) >= max_matches,
            "matches": matches,
        }
    finally:
        conn.close()


def main() -> int:
    """Entry point reading JSON command from stdin and emitting JSON response."""
    started = time.monotonic()
    try:
        raw = sys.stdin.read(131_072)
        if not raw.strip():
            raise ValueError("Empty stdin JSON payload")
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("JSON input must be an object")

        action = str(payload.get("action") or "").strip()
        db_path = str(payload.get("dbPath") or "").strip()
        if not db_path:
            raise ValueError("Field 'dbPath' is required")

        try:
            timeout_sec = max(0.5, min(10.0, float(payload.get("timeoutSec", 5.0))))
        except (TypeError, ValueError) as exc:
            raise ValueError("timeoutSec must be numeric") from exc
        deadline = started + timeout_sec

        if action == "schema":
            out = handle_schema(db_path, deadline)
        elif action == "query":
            out = handle_query(payload, db_path, deadline)
        elif action == "search":
            out = handle_search(payload, db_path, deadline)
        else:
            raise ValueError(f"Unsupported SQLite action: {action}")

        out["durationMs"] = round((time.monotonic() - started) * 1000, 2)
        sys.stdout.write(json.dumps(out))
        return 0
    except Exception as exc:  # noqa: BLE001
        sys.stdout.write(
            json.dumps({
                "ok": False,
                "error": str(exc),
                "durationMs": round((time.monotonic() - started) * 1000, 2),
            })
        )
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
