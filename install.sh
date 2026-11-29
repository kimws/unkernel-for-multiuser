#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 unkernel contributors

set -eu
bootstrap_password=${UNKERNEL_ADMIN_PASSWORD-}
unset UNKERNEL_ADMIN_PASSWORD

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$root/deploy/common.sh"
cd -- "$root"

usage() {
    printf '%s\n' 'Usage: ./install.sh [--system-packages]' \
        'Install Node.js if needed, build the web server, and initialize its accounts.' \
        'On Linux, --system-packages also installs curl, certificates, and archive utilities.'
}

install_system_packages() {
    [ "$(uname -s)" = Linux ] || die '--system-packages is available on Linux.'
    if command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update
        sudo apt-get install -y ca-certificates curl tar gzip coreutils
    elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y ca-certificates curl tar gzip coreutils
    elif command -v pacman >/dev/null 2>&1; then
        sudo pacman -S --needed ca-certificates curl tar gzip coreutils
    else
        die 'Install ca-certificates, curl, tar, gzip, and coreutils with your distribution package manager.'
    fi
}

install_node() (
    [ -z "${UNKERNEL_NODE:-}" ] || die 'UNKERNEL_NODE must point to a working Node.js 24+ binary.'
    case "$(uname -s):$(uname -m)" in
        Linux:x86_64) platform=linux-x64 ;;
        Darwin:x86_64) platform=darwin-x64 ;;
        Darwin:arm64) platform=darwin-arm64 ;;
        *) die 'Automatic Node installation supports x86_64 Linux and x86_64/arm64 macOS. Install Node.js 24+ manually.' ;;
    esac
    command -v curl >/dev/null 2>&1 || die 'curl is required. On Linux, run ./install.sh --system-packages.'
    [ ! -e "$node_home" ] || die "The managed Node installation at $node_home is incomplete. Move it aside before reinstalling."
    umask 077
    mkdir -p "$(dirname -- "$node_home")"
    scratch=$(mktemp -d "$(dirname -- "$node_home")/node-install.XXXXXXXX")
    trap 'rm -rf -- "$scratch"' EXIT
    trap 'exit 1' HUP INT TERM
    cd -- "$scratch"

    index=https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
    curl -fsSL --retry 3 "$index" -o SHASUMS256.txt
    archive=$(awk -v platform="$platform" '
        $2 ~ ("^node-v24\\.[0-9]+\\.[0-9]+-" platform "\\.tar\\.gz$") { print $2; exit }
    ' SHASUMS256.txt)
    [ -n "$archive" ] || die 'The official Node.js archive was not found in SHASUMS256.txt.'
    version=${archive#node-}
    version=${version%-$platform.tar.gz}
    curl -fsSL --retry 3 "https://nodejs.org/dist/$version/$archive" -o "$archive"
    awk -v archive="$archive" '$2 == archive' SHASUMS256.txt > checksum
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum -c checksum
    else
        shasum -a 256 -c checksum
    fi
    tar -xzf "$archive"
    mv -- "${archive%.tar.gz}" "$node_home"
    printf 'Installed Node.js %s at %s\n' "$version" "$node_home"
)

prompt_for_password() {
    [ -t 0 ] || die 'Set UNKERNEL_ADMIN_PASSWORD for the first installation, or run ./install.sh interactively.'
    old_stty=$(stty -g)
    trap 'stty "$old_stty"; printf "\n" >&2; exit 1' HUP INT TERM
    printf 'Initial password for admin: ' >&2
    stty -echo
    IFS= read -r bootstrap_password || bootstrap_password=
    stty "$old_stty"
    trap - HUP INT TERM
    printf '\n' >&2
    [ -n "$bootstrap_password" ] || die 'An initial admin password is required.'
}

case "${1:-}" in
    '') ;;
    --system-packages) [ "$#" -eq 1 ] || die 'Run ./install.sh --help for usage.'; install_system_packages ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
esac

[ "$(id -u)" -ne 0 ] || die 'Run ./install.sh as the account that will run the server.'
if ! find_node || ! (PATH=$(dirname -- "$node_binary"):$PATH; command -v npm >/dev/null 2>&1); then
    install_node
    find_node || die 'The installed Node.js binary could not run on this system.'
fi
PATH=$(dirname -- "$node_binary"):$PATH
export PATH
npm --version >/dev/null 2>&1 || die 'npm is required. Install it alongside Node.js.'

npm install --prefix web --no-package-lock --no-audit --no-fund
# Same-origin Wisp: the guest's apt reaches Debian directly. The public
# proxy refuses a page that is not one of its origins.
KW_WISP=${KW_WISP:-/wisp/} KW_KERNEL_RELEASE=${KW_KERNEL_RELEASE:-v0.2.0-261128-df6d726} npm run build --prefix web
prepare_state_dir
if UNKERNEL_ADMIN_PASSWORD=$bootstrap_password "$node_binary" web/server/init-accounts.ts; then
    :
else
    status=$?
    [ "$status" -eq 2 ] || exit "$status"
    prompt_for_password
    UNKERNEL_ADMIN_PASSWORD=$bootstrap_password "$node_binary" web/server/init-accounts.ts
fi
unset bootstrap_password

printf '\nStart with ./start-server.sh. Stop it with ./stop-server.sh, or register it with ./service.sh install.\n'
