# anvil-ctf

A browser workbench for examining CTF files, packet captures, images and encodings inside a Kali or Ubuntu VM.

## Set up the VM

Install Node.js 20 or newer and npm. While the VM is online, run this command from the repository root as your regular user.

```sh
./scripts/setup-vm.sh
```

Setup uses sudo for system packages, installs the locked npm dependencies and downloads the standalone CyberChef files into `client/public/cyberchef/`. To refresh just those files later, run `./scripts/setup-vm.sh --cyberchef-only` while online.

Disconnect the VM from the network. From the same checkout and user account, start the workbench.

```sh
npm install && npm run dev
```

Open `http://127.0.0.1:5173` in the VM's browser. The tool status menu shows which command-line programs are available.

## Included modules

| Module | What you can do |
| --- | --- |
| Universal Triage | Upload a file to see hashes, its signature, metadata, readable strings and results from installed inspection tools. |
| Forensics & Stego | Step through image bit planes, combine image shares, inspect an audio spectrogram or open an archive layer. Extraction and carving require Bubblewrap and working user namespaces. |
| Interactive PCAP Inspector | Filter packets with tshark, inspect protocol fields and hex, follow streams and export captured objects. |
| Crypto & Misc | Match file signatures, assemble QR tiles and calculate distances between coordinates in a CSV file. |
| Web Lab | Replay requests to local HTTP services and inspect JWT headers and claims. |
| Offline CyberChef | Run recipes in the locally installed copy of CyberChef. |
| Built-In Terminal | Open a shell in the active job directory with Ctrl + backtick. A limited command runner is available when the native terminal is unavailable. |
| Offline Knowledge Hub | Browse notes by topic or search their contents with Ctrl+K. |

## Add notes

Save a Markdown file under `knowledge/`. Use a first-level heading for the document title and second-level headings for searchable sections. Then rebuild the index.

```sh
npm run sync-notes
```

Starting the development server or building the app also rebuilds the index.

## Local execution

The workbench is designed for local VM execution only. The browser interface, API and terminal WebSocket bind to `127.0.0.1`. Keep these ports inside the VM. The terminal runs with your VM user's permissions. Uploads and extracted files are stored under `/tmp/anvil-triage/<jobId>/`.
