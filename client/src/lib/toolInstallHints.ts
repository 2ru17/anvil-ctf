export interface ToolInstallHint {
  usedBy: string;
  apt: string;
  dnf: string;
}

export const TOOL_INSTALL_HINTS: Record<string, ToolInstallHint> = {
  bwrap: {
    usedBy: 'Triage > Archive Carving',
    apt: 'sudo apt-get install -y bubblewrap',
    dnf: 'sudo dnf install -y bubblewrap',
  },
  file: {
    usedBy: 'Triage > File Identification',
    apt: 'sudo apt-get install -y file',
    dnf: 'sudo dnf install -y file',
  },
  exiftool: {
    usedBy: 'Triage > Metadata & EXIF GPS',
    apt: 'sudo apt-get install -y libimage-exiftool-perl',
    dnf: 'sudo dnf install -y perl-Image-ExifTool',
  },
  strings: {
    usedBy: 'Triage > Strings & Indicators',
    apt: 'sudo apt-get install -y binutils',
    dnf: 'sudo dnf install -y binutils',
  },
  xxd: {
    usedBy: 'Triage > Hex & Signatures',
    apt: 'sudo apt-get install -y xxd',
    dnf: 'sudo dnf install -y vim-common',
  },
  binwalk3: {
    usedBy: 'Triage > Embedded Carving',
    apt: 'sudo apt-get install -y binwalk3',
    dnf: 'sudo dnf install -y binwalk',
  },
  binwalk: {
    usedBy: 'Triage > Embedded Carving',
    apt: 'sudo apt-get install -y binwalk',
    dnf: 'sudo dnf install -y binwalk',
  },
  zsteg: {
    usedBy: 'Triage & Forensics > Image Bit-Planes',
    apt: 'sudo apt-get install -y ruby-full ruby-dev && sudo gem install zsteg --no-document',
    dnf: 'sudo dnf install -y ruby ruby-devel && sudo gem install zsteg --no-document',
  },
  steghide: {
    usedBy: 'Forensics & Stego > Archive & Steghide',
    apt: 'sudo apt-get install -y steghide',
    dnf: 'sudo dnf install -y steghide',
  },
  tshark: {
    usedBy: 'Forensics & Stego > Network / PCAP',
    apt: 'sudo apt-get install -y tshark',
    dnf: 'sudo dnf install -y wireshark-cli',
  },
  '7z': {
    usedBy: 'Forensics & Stego > Archive & Disk',
    apt: 'sudo apt-get install -y p7zip-full',
    dnf: 'sudo dnf install -y p7zip p7zip-plugins',
  },
  unrar: {
    usedBy: 'Forensics & Stego > Archive Probe',
    apt: 'sudo apt-get install -y unrar',
    dnf: 'sudo dnf install -y unrar',
  },
  zbarimg: {
    usedBy: 'Triage & Crypto > QR Detection',
    apt: 'sudo apt-get install -y zbar-tools',
    dnf: 'sudo dnf install -y zbar',
  },
  sox: {
    usedBy: 'Forensics & Stego > Audio Stego',
    apt: 'sudo apt-get install -y sox',
    dnf: 'sudo dnf install -y sox',
  },
  python3: {
    usedBy: 'Crypto > RSA Lab & Forensics > DB/Docs/PYC',
    apt: 'sudo apt-get install -y python3',
    dnf: 'sudo dnf install -y python3',
  },
  sqlite3: {
    usedBy: 'Forensics & Stego > DB & Logs',
    apt: 'sudo apt-get install -y sqlite3',
    dnf: 'sudo dnf install -y sqlite',
  },
  curl: {
    usedBy: 'Web Lab > HTTP Repeater',
    apt: 'sudo apt-get install -y curl',
    dnf: 'sudo dnf install -y curl',
  },
  fls: {
    usedBy: 'Forensics & Stego > Disk & Backup',
    apt: 'sudo apt-get install -y sleuthkit',
    dnf: 'sudo dnf install -y sleuthkit',
  },
  icat: {
    usedBy: 'Forensics & Stego > Disk & Backup',
    apt: 'sudo apt-get install -y sleuthkit',
    dnf: 'sudo dnf install -y sleuthkit',
  },
  pdfinfo: {
    usedBy: 'Forensics & Stego > Office & PDF',
    apt: 'sudo apt-get install -y poppler-utils',
    dnf: 'sudo dnf install -y poppler-utils',
  },
  pdftotext: {
    usedBy: 'Forensics & Stego > Office & PDF',
    apt: 'sudo apt-get install -y poppler-utils',
    dnf: 'sudo dnf install -y poppler-utils',
  },
  qpdf: {
    usedBy: 'Forensics & Stego > Office & PDF',
    apt: 'sudo apt-get install -y qpdf',
    dnf: 'sudo dnf install -y qpdf',
  },
  pdfdetach: {
    usedBy: 'Forensics & Stego > Office & PDF',
    apt: 'sudo apt-get install -y poppler-utils',
    dnf: 'sudo dnf install -y poppler-utils',
  },
  readelf: {
    usedBy: 'Forensics & Stego > Binary & Scripts',
    apt: 'sudo apt-get install -y binutils',
    dnf: 'sudo dnf install -y binutils',
  },
  nm: {
    usedBy: 'Forensics & Stego > Binary & Scripts',
    apt: 'sudo apt-get install -y binutils',
    dnf: 'sudo dnf install -y binutils',
  },
  objdump: {
    usedBy: 'Forensics & Stego > Binary & Scripts',
    apt: 'sudo apt-get install -y binutils',
    dnf: 'sudo dnf install -y binutils',
  },
  upx: {
    usedBy: 'Forensics & Stego > Binary & Scripts',
    apt: 'sudo apt-get install -y upx-ucl',
    dnf: 'sudo dnf install -y upx',
  },
  pngcheck: {
    usedBy: 'Triage & Forensics > Structure Repair',
    apt: 'sudo apt-get install -y pngcheck',
    dnf: 'sudo dnf install -y pngcheck',
  },
  john: {
    usedBy: 'Crypto & Misc > Hash Cracker',
    apt: 'sudo apt-get install -y john',
    dnf: 'sudo dnf install -y john',
  },
  hashcat: {
    usedBy: 'Crypto & Misc > Hash Cracker',
    apt: 'sudo apt-get install -y hashcat',
    dnf: 'sudo dnf install -y hashcat',
  },
};
