#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CYBERCHEF_DIR="${REPO_ROOT}/client/public/cyberchef"
CYBERCHEF_ONLY=false

for arg in "$@"; do
  case "${arg}" in
    --cyberchef-only)
      CYBERCHEF_ONLY=true
      ;;
    -h|--help)
      echo "Usage: ./scripts/setup-vm.sh [--cyberchef-only]"
      echo "Installs Kali/Ubuntu CTF CLI tools and downloads standalone CyberChef into client/public/cyberchef/."
      exit 0
      ;;
    *)
      echo "Unknown option: ${arg}" >&2
      exit 1
      ;;
  esac
done

install_vm_packages() {
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "[anvil-ctf] apt-get not found. Install required CLI tools manually with your distribution package manager:"
    echo "  file exiftool strings xxd binwalk steghide tshark 7z unrar zbarimg sox zsteg jq curl python3"
    return 0
  fi

  echo "[anvil-ctf] Updating apt package index and installing forensic/triage dependencies..."
  sudo apt-get update
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y \
    build-essential \
    bubblewrap \
    unzip \
    file \
    libimage-exiftool-perl \
    binutils \
    xxd \
    binwalk \
    steghide \
    tshark \
    p7zip-full \
    zbar-tools \
    sox \
    ruby-full \
    ruby-dev \
    jq \
    curl \
    python3

  echo "[anvil-ctf] Installing unrar (or unrar-free fallback)..."
  sudo apt-get install -y unrar || sudo apt-get install -y unrar-free || true

  if ! command -v zsteg >/dev/null 2>&1; then
    echo "[anvil-ctf] Installing zsteg Ruby gem..."
    sudo gem install zsteg --no-document
  else
    echo "[anvil-ctf] zsteg already present at $(command -v zsteg)."
  fi
}

install_cyberchef() (
  for bin in curl jq unzip; do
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
  if ! command -v npm >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
    echo "Install Node.js 20 or newer and npm before running setup." >&2
    exit 1
  fi
  install_vm_packages
  (
    cd "${REPO_ROOT}"
    npm ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund
    npm rebuild esbuild
    npm rebuild node-pty || echo "[anvil-ctf] Native terminal unavailable. The command runner is still available." >&2
  )
fi

install_cyberchef

echo "[anvil-ctf] Provisioning complete. Run 'npm install && npm run dev' to start the workbench."
