---
domain: OSINT
tags: Computer Science, CTF, OSINT, Geolocation, Metadata, Digital Forensics
---
# Geolocation Chronolocation and Document OSINT

## Coordinate Systems and Conversions

GEOINT challenges express locations across Decimal Degrees (DD), Degrees-Minutes-Seconds (DMS), Open Location Codes (Plus Codes), and Military Grid Reference System (MGRS) strings.

$$\text{DD} = \text{Degrees} + \frac{\text{Minutes}}{60} + \frac{\text{Seconds}}{3600}$$

Apply a negative sign for **South** latitudes and **West** longitudes.

| Format | Example Notation | Decoding / Interpretation |
| :--- | :--- | :--- |
| **Decimal Degrees (DD)** | `14.5632, 120.9947` | Direct latitude/longitude decimals for map pinning |
| **DMS** | `14°33'47.5"N 120°59'40.9"E` | Convert via $D + M/60 + S/3600$ to DD |
| **Plus Code (OLC)** | `7Q63HX7V+7V` (or `HX7V+7V City`) | Base-20 grid using `23456789CFGHJMPQRVWX` |
| **MGRS** | `51P TT 840 110` | Grid Zone Designator + 100km Square + Easting/Northing |
