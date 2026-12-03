#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CYBERCHEF_DIR="${REPO_ROOT}/client/public/cyberchef"
CYBERCHEF_ONLY=false
VERIFY_ONLY=false

usage() {
  cat <<'EOF'
Usage: ./scripts/setup-vm.sh [--cyberchef-only | --verify]

Options:
  --cyberchef-only  Download and verify standalone CyberChef into client/public/cyberchef/ only.
  --verify          Generate offline fixtures in /tmp/anvil-verify/ and run end-to-end tool checks.
  -h, --help        Show this help message.

Supported package managers:
  apt-get (Kali, Ubuntu, Debian) and dnf (Fedora).
Run this script as your regular user (never with sudo). It uses sudo only for OS packages.
EOF
}

for arg in "$@"; do
  case "${arg}" in
    --cyberchef-only)
      CYBERCHEF_ONLY=true
      ;;
    --verify)
      VERIFY_ONLY=true
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: ${arg}" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "${CYBERCHEF_ONLY}" == "true" && "${VERIFY_ONLY}" == "true" ]]; then
  echo "[anvil-ctf] Choose either --cyberchef-only or --verify, not both." >&2
  exit 1
fi

run_offline_verify() {
  if ! command -v node >/dev/null 2>&1; then
    echo "[anvil-ctf] Node.js 20+ is required to run --verify." >&2
    exit 1
  fi
  echo "[anvil-ctf] Running offline end-to-end tool verification..."
  (
    cd "${REPO_ROOT}"
    node --import tsx scripts/verify-tools.mjs
  )
}

if [[ "${VERIFY_ONLY}" == "true" ]]; then
  run_offline_verify
  exit 0
fi

if [[ "${EUID:-$(id -u)}" -eq 0 && "${ANVIL_ALLOW_ROOT_SETUP:-0}" != "1" && "${CYBERCHEF_ONLY}" == "false" ]]; then
  echo "[anvil-ctf] Do not run ./scripts/setup-vm.sh or npm with sudo." >&2
  echo "[anvil-ctf] Running npm as root creates root-owned files in node_modules/ and /tmp/anvil-triage-*." >&2
  echo "[anvil-ctf] Re-run as your regular user; sudo is prompted only for OS package installation." >&2
  exit 1
fi

install_zsteg_gem() {
  if command -v zsteg >/dev/null 2>&1; then
    echo "[anvil-ctf] zsteg already present at $(command -v zsteg)."
    return 0
  fi
  if command -v gem >/dev/null 2>&1; then
    echo "[anvil-ctf] Installing zsteg Ruby gem..."
    sudo gem install zsteg --no-document || echo "[anvil-ctf] Warning: failed to install zsteg gem; PNG/BMP LSB check will stay disabled." >&2
  else
    echo "[anvil-ctf] Warning: RubyGems not found; skipping zsteg installation." >&2
  fi
}

install_apt_packages() {
  echo "[anvil-ctf] Detected apt-get (Kali / Ubuntu / Debian). Updating package index..."
  sudo apt-get update
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y \
    build-essential \
    bubblewrap \
    unzip \
    file \
    libimage-exiftool-perl \
    binutils \
    xxd \
    steghide \
    tshark \
    p7zip-full \
    zbar-tools \
    sox \
    sqlite3 \
    ruby-full \
    ruby-dev \
    jq \
    curl \
    python3 \
    sleuthkit \
    poppler-utils \
    qpdf \
    pngcheck \
    john \
    bzip2 \
    xz-utils

  echo "[anvil-ctf] Installing optional upx-ucl..."
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y upx-ucl || true

  echo "[anvil-ctf] Installing binwalk3 (with fallback to binwalk)..."
  if apt-cache show binwalk3 >/dev/null 2>&1; then
    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y binwalk3 \
      || sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y binwalk \
      || true
  else
    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y binwalk || true
  fi

  echo "[anvil-ctf] Installing optional python3-cryptodome (RSA solver has stdlib fallback)..."
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y python3-cryptodome || true

  echo "[anvil-ctf] Installing unrar (or unrar-free fallback)..."
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y unrar \
    || sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y unrar-free \
    || true

  install_zsteg_gem
}

install_dnf_packages() {
  echo "[anvil-ctf] Detected dnf (Fedora). Installing native forensic and triage packages..."
  sudo dnf install -y \
    gcc \
    gcc-c++ \
    make \
    bubblewrap \
    unzip \
    file \
    perl-Image-ExifTool \
    binutils \
    vim-common \
    binwalk \
    steghide \
    wireshark-cli \
    p7zip \
    p7zip-plugins \
    zbar \
    sox \
    sqlite \
    jq \
    curl \
    python3 \
    ruby \
    ruby-devel \
    sleuthkit \
    poppler-utils \
    qpdf \
    pngcheck \
    john \
    bzip2 \
    xz

  echo "[anvil-ctf] Installing optional upx..."
  sudo dnf install -y upx || true

  echo "[anvil-ctf] Installing optional python3-pycryptodomex (RSA solver has stdlib fallback)..."
  sudo dnf install -y python3-pycryptodomex || sudo dnf install -y python3-cryptodome || true

  install_zsteg_gem

  if ! command -v unrar >/dev/null 2>&1; then
    echo "[anvil-ctf] Note: Fedora default repositories do not include unrar."
    echo "[anvil-ctf] If you need RAR extraction, enable RPM Fusion (nonfree) and run: sudo dnf install unrar"
  fi
}

install_vm_packages() {
  if command -v apt-get >/dev/null 2>&1; then
    install_apt_packages
  elif command -v dnf >/dev/null 2>&1; then
    install_dnf_packages
  else
    echo "[anvil-ctf] Neither apt-get nor dnf found. Install required CLI tools manually:"
    echo "  file exiftool strings xxd binwalk3/binwalk steghide tshark 7z unrar zbarimg sox sqlite3 zsteg bwrap jq curl python3 fls icat pdfinfo pdftotext qpdf pdfdetach readelf nm objdump upx pngcheck john bzip2 xz"
  fi
}

install_npm_dependencies() (
  cd "${REPO_ROOT}"
  echo "[anvil-ctf] Installing locked npm dependencies as regular user '$(id -un)' (do not run npm with sudo)..."
  npm ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund

  local npm_version npm_major
  npm_version="$(npm --version)"
  npm_major="${npm_version%%.*}"

  if [[ "${npm_major}" =~ ^[0-9]+$ ]] && (( npm_major >= 12 )); then
    echo "[anvil-ctf] Detected npm ${npm_version} (12+). Approving build scripts for node-pty and esbuild..."
    if npm install-scripts --help >/dev/null 2>&1; then
      npm install-scripts approve node-pty esbuild || true
    elif npm approve-scripts --help >/dev/null 2>&1; then
      npm approve-scripts node-pty esbuild || true
    fi
    npm rebuild --allow-scripts=esbuild,node-pty --ignore-scripts=false esbuild
    npm rebuild --allow-scripts=esbuild,node-pty --ignore-scripts=false node-pty \
      || echo "[anvil-ctf] Native terminal unavailable. The command runner is still available." >&2
  else
    npm rebuild --ignore-scripts=false esbuild
    npm rebuild --ignore-scripts=false node-pty \
      || echo "[anvil-ctf] Native terminal unavailable. The command runner is still available." >&2
  fi

  if node -e "import('node-pty').then(m => process.exit(typeof (m.spawn ?? m.default?.spawn) === 'function' ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then
    echo "[anvil-ctf] Native terminal (node-pty) ready (pty=true)."
  else
    echo "[anvil-ctf] Native terminal unavailable (pty=false). The command runner is still available." >&2
  fi
)

install_cyberchef() (
  for bin in curl jq unzip sha256sum; do
    if ! command -v "${bin}" >/dev/null 2>&1; then
      echo "[anvil-ctf] Missing required tool '${bin}' to download CyberChef." >&2
      exit 1
    fi
  done

  echo "[anvil-ctf] Querying latest GCHQ/CyberChef release..."
  local release_json asset download_url digest work_dir entry
  release_json="$(curl -fsSL --proto '=https' --max-time 30 "https://api.github.com/repos/gchq/CyberChef/releases/latest")"
  asset="$(jq -ec 'first(.assets[] | select(.name | test("^CyberChef_.*\\.zip$")))' <<<"${release_json}")"
  download_url="$(jq -er '.browser_download_url' <<<"${asset}")"
  digest="$(jq -er '.digest' <<<"${asset}")"
  if [[ ! "${digest}" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    echo "Missing SHA-256 digest for the CyberChef release." >&2
    exit 1
  fi

  mkdir -p "${CYBERCHEF_DIR%/*}"
  work_dir="$(mktemp -d "${CYBERCHEF_DIR%/*}/.cyberchef-install-XXXXXX")"
  trap 'rm -rf -- "${work_dir}"' EXIT
  echo "[anvil-ctf] Downloading ${download_url}..."
  curl -fsSL --proto '=https' --max-time 600 -o "${work_dir}/release.zip" "${download_url}"
  (cd "${work_dir}" && printf '%s  release.zip\n' "${digest#sha256:}" | sha256sum -c -)

  unzip -q "${work_dir}/release.zip" -d "${work_dir}/site"
  entry="$(find "${work_dir}/site" -maxdepth 1 -type f \( -name 'CyberChef_*.html' -o -name 'index.html' \) -print -quit)"
  if [[ -n "${entry}" ]]; then
    cp -- "${entry}" "${work_dir}/site/CyberChef.html"
  elif [[ ! -f "${work_dir}/site/CyberChef.html" ]]; then
    echo "CyberChef entry page missing from the release." >&2
    exit 1
  fi

  if [[ -e "${CYBERCHEF_DIR}" ]]; then
    mv -- "${CYBERCHEF_DIR}" "${work_dir}/previous"
  fi
  if ! mv -- "${work_dir}/site" "${CYBERCHEF_DIR}"; then
    if [[ -e "${work_dir}/previous" ]]; then mv -- "${work_dir}/previous" "${CYBERCHEF_DIR}"; fi
    exit 1
  fi
  echo "[anvil-ctf] Offline CyberChef ready at client/public/cyberchef/CyberChef.html"
)

if [[ "${CYBERCHEF_ONLY}" == "false" ]]; then
  if ! command -v npm >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
    echo "Install Node.js 20 or newer and npm before running setup." >&2
    exit 1
  fi
  install_vm_packages
  install_npm_dependencies
fi

install_cyberchef

echo "[anvil-ctf] Provisioning complete. Run './scripts/setup-vm.sh --verify' to check tools offline, then 'npm run dev'."
