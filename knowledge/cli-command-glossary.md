---
domain: Playbooks
tags: [CLI, Linux, OverTheWire, Bandit, pipes, grep, find, awk, sed, archives, hex, forensics, network, crypto, glossary]
---
# CLI Command Glossary

## OverTheWire and Linux Essentials

Use these commands for navigating directories, inspecting hidden files, checking permissions, and reading file metadata before guessing encodings.

| Command | Common Flags | Purpose |
| --- | --- | --- |
| `ls` | `-la`, `-lh`, `-R` | List hidden dotfiles, permissions, sizes, and subdirectories |
| `cat` | `-A`, `-n`, `-b` | Print file contents and reveal tabs, carriage returns, and control bytes |
| `file` | `-b`, `-i`, `-z` | Identify magic bytes and MIME types even when extensions lie |
| `find` | `-type f`, `-name`, `-size`, `-perm`, `-user` | Locate files by name, exact byte size (`1033c`), SUID bits (`-4000`), or owner |
| `stat` | `-c '%a %s %n'`, `-L` | View inode numbers, octal permissions, and MAC timestamps |
| `tree` | `-a`, `-L 2`, `-s` | Print folder hierarchy including hidden entries and sizes |
| `chmod` | `+x`, `600`, `-R` | Mark binaries executable or lock private SSH keys to `600` |
| `diff` | `-u`, `-y`, `-rq` | Compare two files or directory trees for differences |
| `wc` | `-l`, `-c`, `-w` | Count lines, bytes, or words |
| `head` | `-n 20`, `-c 64` | Preview the first lines or raw leading bytes |
| `tail` | `-n 20`, `-n +2`, `-c 64` | Read trailing lines, skip header rows, or inspect EOF trailers |

List all files including dotfiles and human-readable sizes:

```sh
ls -lah
```

Find regular files with an exact byte size of 1033 bytes that are not executable:

```sh
find . -type f -size 1033c ! -executable
```

Inspect non-printing characters and line endings inside a text challenge file:

```sh
cat -A test.txt
```

Identify magic bytes inside compressed wrappers:

```sh
file -bz artifact.bin
```

## Piping and Text Wrangling

Chain small filters with `|` to isolate flags, count unique tokens, slice delimited columns, or apply simple character transforms.

| Command | Common Flags | Purpose |
| --- | --- | --- |
| `grep` | `-i`, `-E`, `-o`, `-r`, `-v`, `-a` | Search text or binary streams (`-a`) for patterns and extract matches (`-o`) |
| `sort` | `-u`, `-n`, `-r`, `-k`, `-t` | Sort lines alphabetically, numerically (`-n`), or deduplicated (`-u`) |
| `uniq` | `-c`, `-u`, `-d` | Count repeated adjacent lines (`-c`) or isolate lines appearing once (`-u`) |
| `tr` | `-d`, `-s`, `-c` | Translate character sets (ROT13), squeeze spaces, or strip characters |
| `cut` | `-d ':'`, `-f 1,7`, `-b 1-16` | Extract specific delimited columns or byte ranges |
| `awk` | `-F:`, `'{print $1}'` | Print reordered columns, filter fields, and sum values |
| `sed` | `-n '1,20p'`, `-E`, `'s/a/b/g'` | Print line slices or apply regex search-and-replace |
| `rev` | (no flags needed) | Reverse character order on every line |
| `tee` | `-a` | Save intermediate pipe output to disk while continuing the pipeline |
| `xargs` | `-0`, `-n 1`, `-I {}` | Pass stdin items safely into downstream commands |

Extract readable strings, match flag text case-insensitively, and deduplicate results:

```sh
strings test.txt | grep -i flag | sort -u
```

Find the single unique line in a file filled with repeated decoy lines (Bandit classic):

```sh
sort data.txt | uniq -u
```

Apply ROT13 substitution with `tr`:

```sh
cat encoded.txt | tr 'A-Za-z' 'N-ZA-Mn-za-m'
```

Extract the second colon-delimited field and reverse it:

```sh
cut -d ':' -f 2 data.txt | rev
```

Summarize top client IPs from an access log:

```sh
awk '{print $1}' access.log | sort | uniq -c | sort -nr | head -n 15
```

## Archives, Encoding, and Hex

Use these tools to unwrap Base64/Base32 payloads, slice binary offsets, inspect hex dumps, and unpack multi-layer archives.

| Command | Common Flags | Purpose |
| --- | --- | --- |
| `base64` | `-d`, `-i`, `-w 0` | Decode or encode Base64 streams |
| `base32` | `-d`, `-i`, `-w 0` | Decode or encode Base32 streams |
| `xxd` | `-l 128`, `-s 0x80`, `-p`, `-r` | Print hex+ASCII dumps or convert plain hex back to binary (`-r`) |
| `hexdump` | `-C`, `-n 128`, `-s` | Canonical hex and ASCII byte viewer |
| `od` | `-Ax -tx1 -tc`, `-N` | Dump bytes in hex, octal, decimal, or ASCII |
| `strings` | `-n 6`, `-t x`, `-el`, `-a` | Extract printable ASCII or UTF-16LE (`-el`) strings with hex offsets (`-t x`) |
| `tar` | `-tf`, `-xf`, `-xzf`, `-xjf`, `-xJf` | List (`-t`) or extract (`-x`) tar, gzip, bzip2, and xz archives |
| `gzip` | `-dc`, `-l`, `-k` | Decompress `.gz` blobs to stdout (`-dc`) without deleting source |
| `bzip2` | `-dc`, `-k` | Decompress `.bz2` blobs to stdout |
| `xz` | `-dc`, `-l`, `-k` | Decompress `.xz` or `.lzma` blobs to stdout |
| `unzip` | `-l`, `-P PASS`, `-p`, `-d DIR` | List, pipe, or password-extract ZIP files |
| `7z` | `l`, `x`, `-pPASS`, `-oDIR` | List or unpack 7z, ZIP, ISO, and cabinet archives |
| `dd` | `if=`, `of=`, `bs=1`, `skip=`, `count=` | Carve exact byte slices at raw file offsets |

Decode Base64 and inspect the resulting magic bytes:

```sh
base64 -d payload.b64 | xxd -l 64
```

Carve 256 bytes starting at offset 512 from a polyglot image:

```sh
dd if=polyglot.png bs=1 skip=512 count=256 status=none | xxd
```

Scan UTF-16LE strings with hexadecimal file offsets:

```sh
strings -el -t x artifact.bin | grep -i flag
```

List files inside a `.tar.gz` archive before extracting:

```sh
tar -tzf backup.tar.gz
```

## Forensics, Network, and Crypto Quick Flags

Quick flag reference for image stego, disks, SQLite, PDFs, PCAPs, HTTP, OpenSSL, SSH, and ELF reversing.

| Command | Common Flags | Purpose |
| --- | --- | --- |
| `exiftool` | `-a -u -g1`, `-n`, `-b`, `-j` | Dump all metadata groups, numeric GPS coordinates, or raw binary tags |
| `binwalk` | `-e`, `-M`, `-E`, `-C DIR` | Detect embedded signatures, carve layers recursively (`-Me`), or check entropy |
| `steghide` | `info`, `extract -sf`, `-p ""` | Check or extract payloads hidden in JPEG, BMP, WAV, or AU carriers |
| `zsteg` | `-a`, `-v`, `-E SPEC` | Scan PNG and BMP LSB channels across bit orders |
| `pngcheck` | `-v`, `-7`, `-p` | Validate PNG chunk CRCs, dimensions, and tEXt metadata |
| `sqlite3` | `-readonly`, `-header`, `-column`, `-csv` | Query SQLite databases safely without modifying journal files |
| `fls` | `-r`, `-p`, `-d`, `-o OFFSET` | List allocated and deleted (`-d`) entries in disk filesystem images |
| `icat` | `-o OFFSET`, `-r` | Recover file contents by inode from disk images |
| `pdfinfo` | `-meta`, `-js` | Read PDF metadata, XMP XML, and embedded JavaScript |
| `pdftotext` | `-layout`, `-raw` | Dump visible or stream-order hidden text from PDF pages |
| `qpdf` | `--qdf`, `--stream-data=uncompress` | Expand compressed PDF object streams for manual inspection |
| `tshark` | `-r`, `-Y`, `-T fields`, `-e`, `-z` | Filter PCAP packets, extract protocol columns, or follow TCP/HTTP streams |
| `tcpdump` | `-nn`, `-A`, `-X`, `-r` | Quick ASCII/hex packet dump from PCAP files |
| `curl` | `-X`, `-H`, `-d`, `-b`, `-i`, `-L`, `--noproxy '*'` | Send scripted HTTP requests with headers, cookies, and response headers |
| `nc` | `-lvnp PORT`, `-u` | Open raw TCP/UDP connections or local listeners |
| `openssl` | `s_client`, `rsa`, `x509`, `enc` | Inspect TLS chains, RSA keys, certificates, and symmetric ciphers |
| `ssh` | `-i KEY`, `-p PORT`, `-L` | Connect with private keys, custom ports, or local port forwarding |
| `python3` | `-c`, `-m http.server` | Run inline byte math or spin up a local HTTP file server |
| `john` | `--wordlist=`, `--format=`, `--show` | Crack password hashes offline |
| `readelf` | `-h`, `-S`, `-s`, `-d`, `-a` | Inspect ELF headers, sections, symbols, and shared libraries |
| `objdump` | `-d -M intel`, `-s -j .rodata` | Disassemble binaries in Intel syntax or dump section bytes |
| `nm` | `-D`, `-C`, `-n` | Print dynamic or demangled symbol tables |
| `upx` | `-t`, `-d -o OUT`, `-l` | Test or unpack UPX-compressed executables |
| `ldd` | `-v` | List dynamic shared library dependencies |

Inspect all EXIF tags including duplicates and unknown fields:

```sh
exiftool -a -u -g1 image.jpg
```

Filter HTTP requests in a PCAP and extract host and URI columns:

```sh
tshark -r traffic.pcap -Y "http.request" -T fields -e http.host -e http.request.uri
```

Follow TCP stream 0 as ASCII text:

```sh
tshark -r traffic.pcap -q -z follow,tcp,ascii,0
```

Disassemble an ELF binary in Intel syntax and inspect `.rodata`:

```sh
objdump -d -M intel challenge.elf | grep -A 20 "<main>"
```

Inspect an RSA public or private PEM key:

```sh
openssl rsa -in key.pem -text -noout
```
