---
domain: Playbooks
tags: [triage, signatures, artifacts]
---
# First-pass artifact triage

## Identify the file

Hash the original and work on a copy. Compare the extension, detected format, and header bytes. Run buttons use the active triage job's original upload. For manual commands, replace `input/artifact.bin` with the relative path of your copy.

```sh run=sha256
sha256sum -- input/artifact.bin
```

```sh run=file
file -b -- input/artifact.bin
```

```sh run=hex
xxd -l 128 input/artifact.bin
```

## Match the signal to the next check

| Signal | Check | Follow-up |
| --- | --- | --- |
| Extension and header disagree | Compare `file` with `xxd` and check offsets | Rename a working copy only after validating the container |
| Image with odd dimensions, palette, or alpha | Run `exiftool` and inspect channels | Check frame count, unused palette entries, and bytes after the end marker |
| PDF with little selectable text | Compare `pdfinfo` and `pdftotext` | Check attachments and whether pages are scanned images |
| Archive with unexpected size or nesting | List entries and uncompressed sizes | Check absolute paths, parent references, and symlinks before extracting |
| Capture with repeated bursts | Compare protocol and conversation summaries | Sort by timestamp and examine packet lengths, gaps, and retransmits |
| Filesystem image | List partitions with `mmls` | Record the sector size and partition start before using `fls` |
| Executable or macro document | Inspect headers, metadata, and printable strings | Keep the original inert and record offsets for any evidence |
| Printable text with periodic separators | Inspect line endings, alphabet, and record length | Try decoding a small sample, then validate the resulting header |
