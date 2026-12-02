---
domain: Web
tags: [HTTP, SQLi, SSTI, JWT, CLI, CSV, ciphers]
---
# Web, crypto, and CLI reference

## Local HTTP and log inspection

Use a loopback service for the HTTP example. The command bypasses proxy settings and prints response headers with the body.

```sh
curl --noproxy '*' -sS -i --max-time 5 -- http://127.0.0.1:8080/health
```

```sh
awk '{print $1}' access.log | sort | uniq -c | sort -nr | head
sed -n '1,20p' access.log
jq -r '.events[] | [.timestamp, .status] | @tsv' events.json
python3 -c 'import csv, sys; print(sum(1 for _ in csv.DictReader(sys.stdin)))' < data.csv
```

The `awk` command assumes a whitespace-delimited log with the client address in the first field. The CSV parser handles quoted commas and embedded newlines.

## SQLi, SSTI, and JWT review

| Area | What to trace | Expected control |
| --- | --- | --- |
| SQLi | Request inputs to SQL statements, including query builders and stored procedures | Bound parameters for data values and allowlists for dynamic identifiers |
| SSTI | Request input to template compilation and rendering | Fixed template sources, minimal rendering context, and output escaping for the destination context |
| JWT | Token parsing, key selection, signature and claims validation | Server-selected algorithm and trusted keys, issuer and audience checks, expiration and applicable clock skew, and distinct rules for each token type |

Check rejection behavior with unit tests that use invalid input, expired test tokens, and keys outside the configured trust set. A decoded JWT header or payload is unverified data.

## Cipher and encoding cues

Domain: Crypto

| Cue | Candidate | Verify offline |
| --- | --- | --- |
| Even-length text contains only hex digits | Hex encoding | Decode a sample and check for recognizable bytes |
| Base64 alphabet with optional terminal padding | Base64 or Base64url | Decode with the matching alphabet and inspect the resulting bytes |
| Word boundaries survive and letter frequencies shift | Caesar or simple substitution | Compare frequency ranks and repeated word shapes |
| Periodicity in letter frequencies | Repeating-key classical cipher | Compare candidate periods and check against a known sample |
| Repeated equal-sized blocks | Deterministic blocks, repeated records, or ECB | Compare record structure and inspect algorithm metadata |
| Fixed-length hex digest | Hash, identifier, or random bytes | Confirm length and context against the producer's format |

## Decode local samples

Domain: Misc

```sh
printf '%s' '68656c6c6f' | xxd -r -p
printf '%s' 'aGVsbG8=' | base64 -d
```
