#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 unkernel contributors

set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$root/deploy/common.sh"
cd -- "$root/web"

if [ ! -f .output/server/index.mjs ]; then
    printf '%s\n' 'Web build not found. From the repository root, run pnpm build:web or npm run build --prefix web.' >&2
    exit 1
fi

export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-8080}"
find_node || die 'Node.js 24 or newer is required. Run ./install.sh from the repository root.'
prepare_state_dir
exec "$node_binary" .output/server/index.mjs
