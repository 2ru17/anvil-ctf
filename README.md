# anvil-ctf

An offline browser workbench for inspecting CTF files, packet captures, images, audio, databases, logs, encodings, and local web targets inside a Kali, Ubuntu, Debian, or Fedora VM.

## VM Setup

Install Node.js 20 or newer and npm. While the VM is online, run the setup script from `anvil-ctf/` as your regular user (never with `sudo`).

```sh
./scripts/setup-vm.sh
```

The script detects your package manager automatically:

- **Kali, Ubuntu, Debian (`apt`):** installs `build-essential`, `bubblewrap`, `file`, `libimage-exiftool-perl`, `binutils`, `xxd`, `binwalk3` (falling back to `binwalk`), `steghide`, `tshark`, `p7zip-full`, `unrar` (or `unrar-free`), `zbar-tools`, `sox`, `sqlite3`, `sleuthkit`, `poppler-utils`, `qpdf`, `pngcheck`, `john`, `bzip2`, `xz-utils`, optional `upx-ucl`, `python3`, optional `python3-cryptodome`, `ruby-dev` + `zsteg`, `jq`, `curl`, and `unzip`.
- **Fedora (`dnf`):** installs `gcc`, `gcc-c++`, `make`, `bubblewrap`, `file`, `perl-Image-ExifTool`, `binutils`, `vim-common`, `binwalk`, `steghide`, `wireshark-cli`, `p7zip`, `p7zip-plugins`, `zbar`, `sox`, `sqlite`, `sleuthkit`, `poppler-utils`, `qpdf`, `pngcheck`, `john`, `bzip2`, `xz`, optional `upx`, `python3`, optional `python3-pycryptodomex`, `ruby-devel` + `zsteg`, `jq`, `curl`, and `unzip`. Fedora default repositories do not ship `unrar`; enable RPM Fusion (nonfree) and run `sudo dnf install unrar` if you need RAR support.

Setup uses `sudo` only for OS packages, installs the locked npm dependencies as your regular user, rebuilds `esbuild` and `node-pty`, and downloads standalone CyberChef (verified by SHA-256) into `client/public/cyberchef/`. To refresh only CyberChef later while online:

```sh
./scripts/setup-vm.sh --cyberchef-only
```

### Manual npm Installation and npm 12+

If you install dependencies manually instead of running `./scripts/setup-vm.sh`:

- Always run `npm ci` or `npm install` as your regular user. Never run `sudo npm` (root-owned files in `node_modules/` or `/tmp/anvil-triage-*` will break regular-user runs).
- Do not run `npm update`, which changes locked package versions.
- On npm 12 or newer, lifecycle scripts for native dependencies are blocked by default. Root `package.json` declares `allowScripts` for `esbuild` and `node-pty`. If your npm version still blocks `node-pty`, approve and rebuild explicitly:

```sh
npm install-scripts approve node-pty esbuild
npm rebuild esbuild node-pty
```

## Offline Self-Test (`--verify`)

Disconnect the VM from the network and verify the local stack against deterministic fixtures generated in `/tmp/anvil-verify/` (a PNG + ZIP polyglot with trailing bytes, a password-locked ZIP with password `anvil`, a SQLite 3 database, and a DNS/HTTP PCAP):

```sh
./scripts/setup-vm.sh --verify
```

You can also run the same check directly with:

```sh
npm run verify-tools
```

## Running Locally

Start the development server from `anvil-ctf/` as your regular user:

```sh
npm run dev
```

Open `http://127.0.0.1:5173` in the VM browser. The top-bar health menu reports which CLI tools are available and whether `node-pty` is active. Missing optional tools disable only their own check and never crash a job.

To build and serve the production bundle directly from Express on `http://127.0.0.1:4173`:

```sh
npm run build
npm start
```

## Optional Docker Usage (Localhost Only)

An optional `Dockerfile` builds a Debian Bookworm image containing Node 22, Python 3, the forensic CLI tools, and pre-fetched offline CyberChef.

```sh
docker build -t anvil-ctf .
docker run --rm -p 127.0.0.1:5173:5173 -p 127.0.0.1:4173:4173 anvil-ctf
```

Open `http://127.0.0.1:5173` on your host. Keep the `-p 127.0.0.1:...` host binding so ports are never exposed to the LAN. Inside the container, Express still binds strictly to `127.0.0.1` and enforces `Host`, `Origin`, and `X-Session-Token` validation; the entrypoint relays only the container bridge interface to loopback.

Bubblewrap carving and archive extraction require working user namespaces. If Docker's default seccomp policy blocks `unshare` inside the container, pass `--security-opt seccomp=unconfined` when running untrusted extractions.

## Included Modules

| Module | Capabilities |
| --- | --- |
| Universal Triage | Drag-and-drop upload with SHA-256/MD5 hashes, magic-byte and extension mismatch checks (including disk images, compressed blobs, Office/PDF docs, and `.pyc`/ELF binaries), `file`, `exiftool` (with inline EXIF GPS SVG world-grid pin preview), `strings`, `xxd`, `binwalk3`/`binwalk` JSON and recursive carving, automatic empty-passphrase `steghide` check on JPEG/BMP/WAV/AU, `pngcheck` and JPEG quantization table summary, hash indicator extraction, byte-entropy sparkline, interactive hex byte patcher and offset slicer with re-triage, and a per-job handoff scratchpad with status tags and JSON import/export. |
| Forensics & Stego | Canvas RGB/Alpha bit-plane stepper and LSB extractor, visual cryptography share combiner, PNG chunk/IHDR CRC validator (`pngcheck`) and dimension brute-forcer, JPEG quantization table (DQT) LSB inspector and EOI/IEND trailing-byte extractor, Disk & Backup inspector (`fls`/`icat`/`7z`/`bzip2`/`xz`/`gzip` with 1-click extract and re-triage), Office & PDF deep inspector (`.docx`/`.xlsx`/`.pptx`/`.odt` XML tree, comments, tracked changes, media, static VBA macro strings, plus `pdfinfo`/`pdftotext`/`qpdf`/`pdfdetach` and `/FlateDecode` stream inflater), static ELF/PE/UPX/Python `.pyc` bytecode disassembler and JS/PowerShell deobfuscator, audio spectrogram with Goertzel DTMF and Morse decoders, archive/steghide wordlist probes, interactive `tshark` PCAP inspector with USB HID decoding, read-only SQLite 3 inspector, and access log analyzer. |
| Crypto & Misc | Recursive Onion Decoder and Classical Brute-Forcer with auto-parsing (`\xNN`, `0xNN`, `%NN`, `\uXXXX`, HTML entities, decimal/octal/binary streams), Decimal-to-ASCII step, Use Output as Input chaining, and Final Cipher Sweep (ROT1-25, ROT47, byte additive shifts `-128..+127` + manual slider, single-byte XOR, Atbash, reverse, ranked by cribs), offline Hash Identifier and Fast Wordlist Cracker (MD5, SHA-1, SHA-256, SHA-512, NTLM, bcrypt, `$1$`/`$5$`/`$6$`/`$y$`, client-side plus optional `john`/`hashcat`), collapsible 0-127 ASCII & live Bin/Oct/Dec/Hex/UTF-8 converter drawer, offline Python RSA solver, signature radar, QR tile reassembler, and CSV/Haversine coordinate cruncher. |
| Web Lab | Localhost-only HTTP request repeater and JWT inspector with offline HS256/HS384/HS512 wordlist cracking seeded from active triage jobs or the bundled mini CTF wordlist. |
| Offline CyberChef | Embedded standalone copy served from `client/public/cyberchef/` defaulting to Dark theme with responsive full-toolbar layout and one-click Send To routing. |
| Command Builder | CyberChef-style 3-zone visual Unix pipeline builder (`Ctrl`/shortcut `7`) with live `--help` flag parsing (`POST /api/cmd-builder/help`), curated metadata for 58 OverTheWire/Linux/CTF binaries plus any local tool lookup, inline typed argument inputs, drag-and-drop pipe reordering, synced command editor with Tab/Enter autocomplete for commands/flags/job files, and bidirectional links to the CLI Command Glossary. |
| Built-In Terminal | Slide-up `xterm.js` shell (`Ctrl` + backtick) powered by `node-pty` booting directly in the active job `input/` directory with quick-jump pills (`input/`, `extracted/`, `job root`, `~`), optional auto-cd on job switch, interactive PTY status/reconnect control with stall diagnostics, and a restricted read-only command runner fallback when PTY is unavailable. |
| Offline Knowledge Hub | Searchable local Markdown playbooks (`Ctrl+K`) compiled with `npm run sync-notes`, including the CLI Command Glossary with one-click Open in Builder loading. |

## Adding Knowledge Notes

Save Markdown files under `knowledge/` with a level-1 heading for the title and level-2 headings for searchable sections, then rebuild the offline index:

```sh
npm run sync-notes
```

`npm run dev` and `npm run build` also run `sync-notes` automatically.

## Localhost VM Security

- Express, Vite, and the terminal WebSocket bind strictly to `127.0.0.1` and never to `0.0.0.0`.
- Non-localhost `Host` or `Origin` headers and cross-site requests are rejected with HTTP 403. Protected API routes and WebSocket upgrades require a per-boot random `X-Session-Token`.
- Every CLI binary runs via `execFile` with explicit argument arrays, `--` option terminators where supported, buffer limits, and process timeouts. No shell string interpolation is used.
- Uploads, extracted files, and handoff notes are isolated under a per-UID private directory (`/tmp/anvil-triage-<uid>/<jobId>/`, mode `0700`) with realpath, `O_NOFOLLOW`, and link-count checks. If a directory has wrong ownership or permissions, the server prints the exact path and fix command.
- SQLite inspection opens databases strictly read-only (`?mode=ro&immutable=1`, `PRAGMA query_only = ON`, statement validation, and SQLite authorizer callback) blocking `ATTACH`, `PRAGMA` writes, `DROP`, `INSERT`, `UPDATE`, and `DELETE`.
- The interactive PTY runs with your local VM user's permissions. Keep this tool on a local VM and never expose its ports to a shared network.
