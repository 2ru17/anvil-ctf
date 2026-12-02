---
domain: CVEs & History
tags: [CVE, history, attribution]
---
# OSINT and cyber history

## Incidents and campaigns

| Year | Event | Identifier or scope | Evidence or attribution |
| --- | --- | --- | --- |
| 1988 | Morris worm | Networked Unix systems | Robert Tappan Morris was convicted. Outbreak records show resource exhaustion across affected hosts. |
| 2010 | Stuxnet | Siemens Step7 and industrial controllers | Publicly identified in 2010. Controller changes and Windows artifacts were central to analysis. |
| 2016 | Mirai | IoT botnet and DDoS | U.S. prosecutions identified three original operators. Later variants have separate operators. |
| 2017 | WannaCry / EternalBlue | MS17-010, CVE-2017-0144, SMBv1 | The U.S. attributed WannaCry to North Korea. EternalBlue names the SMB exploit associated with propagation. |
| 2017 | NotPetya | Destructive malware seeded through M.E.Doc updates | U.S. charges attributed the operation to GRU officers associated with Sandworm. |
| 2017 | Equifax | Apache Struts, CVE-2017-5638 | U.S. prosecutors charged four members of China's People's Liberation Army in 2020. |
| 2020 | SolarWinds Orion | Compromised software updates carrying SUNBURST | The U.S. attributed the campaign to Russia's SVR. Compare installed versions with vendor advisories and review downstream identity activity. |
| 2023 | MOVEit Transfer | CVE-2023-34362, SQL injection | CISA and FBI linked the campaign to CL0P. Review transfer logs and prioritize externally exposed instances. |

## Vulnerability lookup

| Name | CVE | Affected surface | Defensive check |
| --- | --- | --- | --- |
| Heartbleed | CVE-2014-0160 | OpenSSL TLS heartbeat bounds handling | Compare installed builds with patched releases. Assess certificate and secret exposure. |
| Shellshock | CVE-2014-6271 | Bash environment function parsing | Inventory Bash builds and services that pass untrusted input through the environment. |
| Dirty COW | CVE-2016-5195 | Linux kernel copy-on-write race | Check the running kernel against the distribution's security advisory and reboot into the fixed build. |
| ProxyLogon | CVE-2021-26855 | Exchange server-side request forgery | Review Exchange patch levels and historical web logs. Treat associated Exchange flaws as distinct CVEs. |
| Log4Shell | CVE-2021-44228 | Apache Log4j 2 JNDI lookup handling | Inventory runtime and embedded JARs. Check advisory guidance for the installed Java and Log4j versions. |
| XZ Utils | CVE-2024-3094 | Backdoored upstream 5.6.0 and 5.6.1 release tarballs | Compare installed library packages with distribution advisories and check whether affected builds reached deployed hosts. |

Use CVE IDs and vendor advisories to match affected versions. Record who made an attribution claim and when they made it. Track malware families and operators separately.

## Actor and campaign names

| Name | Context |
| --- | --- |
| Sandworm | Public reporting associates the name with Russia's GRU and the NotPetya campaign. |
| Russia's SVR | The U.S. named this service in its SolarWinds attribution. |
| CL0P | The name used by CISA and FBI for the MOVEit extortion campaign. |

## Offline OSINT pivots

Domain: OSINT

- **EXIF:** Read latitude, longitude, hemisphere, capture time, time-zone offset, and embedded thumbnail. Record absent fields and compare the thumbnail against the full image.
- **Geolocation:** List script, driving side, route numbers, terrain, and distinctive landmarks. Compare at least two independent features against saved maps or photographs.
- **Timeline:** Keep each raw timestamp and its source. Convert known offsets to UTC. Mark unknown offsets and compare clock drift with a shared event visible in two artifacts.
- **Attribution:** Save source, collection time, and hash. Record what each clue supports and track alternative explanations.

```sh
exiftool -n -GPSLatitude -GPSLongitude -DateTimeOriginal -OffsetTimeOriginal -- photo.jpg
```
