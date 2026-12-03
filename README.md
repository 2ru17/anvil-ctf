# anvil-ctf

An offline browser workbench for inspecting CTF files, packet captures, images, audio, databases, logs, encodings, and local web targets inside a Kali, Ubuntu, Debian, or Fedora VM.

## VM Setup

Install Node.js 20 or newer and npm. While the VM is online, run the setup script from `anvil-ctf/` as your regular user (never with `sudo`).

```sh
./scripts/setup-vm.sh
```

The script detects your package manager automatically:

- **Kali, Ubuntu, Debian (`apt`):** installs `build-essential`, `bubblewrap`, `file`, `libimage-exiftool-perl`, `binutils`, `xxd`, `binwalk3` (falling back to `binwalk`), `steghide`, `tshark`, `p7zip-full`, `unrar` (or `unrar-free`), `zbar-tools`, `sox`, `sqlite3`, `python3`, optional `python3-cryptodome`, `ruby-dev` + `zsteg`, `jq`, `curl`, and `unzip`.
- **Fedora (`dnf`):** installs `gcc`, `gcc-c++`, `make`, `bubblewrap`, `file`, `perl-Image-ExifTool`, `binutils`, `vim-common`, `binwalk`, `steghide`, `wireshark-cli`, `p7zip`, `p7zip-plugins`, `zbar`, `sox`, `sqlite`, `python3`, optional `python3-pycryptodomex`, `ruby-devel` + `zsteg`, `jq`, `curl`, and `unzip`. Fedora default repositories do not ship `unrar`; enable RPM Fusion (nonfree) and run `sudo dnf install unrar` if you need RAR support.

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
| Universal Triage | Drag-and-drop upload with SHA-256/MD5 hashes, magic-byte and extension mismatch checks, `file`, `exiftool`, `strings`, `xxd`, `binwalk3`/`binwalk` JSON and recursive carving, byte-entropy sparkline, interactive hex byte patcher and offset slicer with re-triage, and a per-job handoff scratchpad with status tags and JSON import/export. |
| Forensics & Stego | Canvas RGB/Alpha bit-plane stepper and LSB extractor, visual cryptography share combiner, PNG chunk/IHDR CRC validator and dimension brute-forcer, JPEG EOI and PNG IEND trailing-byte detector/extractor, audio spectrogram with Goertzel DTMF and Morse envelope decoders, archive (`7z`/`unrar`) and `steghide` wordlist probes seeded from job metadata, interactive `tshark` PCAP inspector with USB HID keyboard/mouse canvas decoding, read-only SQLite 3 browser/query inspector, and Apache/Nginx/auth access log analyzer. |
| Crypto & Misc | Recursive onion decoder (Base64/Base64URL/Base32/Hex/Binary/Octal/URL/ASCII85/Base85/Gzip/Zlib), crib-assisted single-byte and repeating-key XOR brute-forcer, Caesar/Vigenere/Atbash/Rail Fence/Affine solvers, offline Python RSA quick-attack runner (direct `p`/`q`/`dp`, low-`e`, Wiener, trial division, Fermat, Pollard rho, common modulus), magic-byte and Base64 signature radar, QR tile reassembler, and CSV/Haversine coordinate cruncher. |
| Web Lab | Localhost-only HTTP request repeater and JWT inspector with offline HS256/HS384/HS512 wordlist cracking seeded from active triage jobs or the bundled mini CTF wordlist. |
| Offline CyberChef | Embedded standalone copy served from `client/public/cyberchef/` with one-click Send To routing. |
| Built-In Terminal | Slide-up `xterm.js` shell (`Ctrl` + backtick) powered by `node-pty` and synced to the active job directory, with a restricted read-only command runner fallback when PTY is unavailable. |
| Offline Knowledge Hub | Searchable local Markdown playbooks (`Ctrl+K`) compiled with `npm run sync-notes`. |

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
