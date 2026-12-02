---
domain: Forensics
tags: [magic bytes, base64, pcap, Wireshark, stego]
---
# Forensics, stego, and packet captures

## Magic bytes and Base64 alignment

| Format | Leading hex | Base64 prefix pattern |
| --- | --- | --- |
| PNG | `89 50 4E 47 0D 0A 1A 0A` | `^iVBORw0KGg[opqr]` |
| JPEG | `FF D8 FF` | `^/9j/` |
| ZIP local header | `50 4B 03 04` | `^UEsDB[A-P]` |
| Gzip | `1F 8B` | `^H4[stuv]` |
| DOS / PE | `4D 5A` | `^TV[opqr]` |
| PDF | `25 50 44 46 2D` | `^JVBERi[0-3]` |
| PCAPNG | `0A 0D 0D 0A` | `^Cg0NC[g-v]` |

- Three aligned bytes determine four Base64 characters.
- Two aligned bytes determine two full characters and the upper four bits of the third. The third character has four possible values when a byte follows. A two-byte standalone input uses the zero-filled choice and one `=` padding character.
- One trailing byte determines one full character and the upper two bits of the next. Match 16 possible values when scanning a longer stream.
- These patterns start on a three-byte boundary. If the header sits inside a larger encoded buffer, decode the buffer and check byte offsets. Verify the file structure after any signature hit.

## Wireshark display filters

| Inspect | Display filter |
| --- | --- |
| DNS requests | `dns.flags.response == 0 && dns.qry.name` |
| HTTP methods and hosts | `http.request` |
| TCP conversation | `tcp.stream == 0` |
| Retransmissions | `tcp.analysis.retransmission` |
| TLS server names when visible | `tls.handshake.extensions_server_name` |
| ICMP traffic | `icmp \|\| icmpv6` |

```sh
tshark -n -r capture.pcapng -q -z io,phs
tshark -n -r capture.pcapng -Y 'dns.flags.response == 0 && dns.qry.name' -T fields -e frame.time_epoch -e dns.qry.name
```

## Inspect nested archives

List entries, declared sizes, link types, and destination paths for each layer. Use a fresh directory and a disk quota. Inspect the inner archive before extracting its contents.

```sh
7z l -slt -- outer.zip
mkdir layer-1
7z x -olayer-1 -- outer.zip
7z l -slt -- layer-1/inner.7z
```

## RGB, LSB, and audio checks

Domain: Stego

- **Image:** Inspect R, G, B, and alpha individually. Step through bit planes 0 to 7. For bit streams, record pixel order, channel order, and bit order. Preserve lossless pixels for LSB comparison.
- **Container:** Check PNG chunk boundaries and trailing bytes after IEND. Inspect embedded thumbnails and frames before treating a single render as complete.
- **Audio:** Compare channels in the waveform and spectrogram. Check reversed playback, time gaps, and repeated tone pairs. For sample LSB work, record PCM bit depth, byte order, and channel interleave.

```sh
zsteg image.png
sox audio.wav -n spectrogram -o spectrum.png
sox audio.wav reversed.wav reverse
```
