# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 unkernel contributors

die() {
    printf '%s\n' "$*" >&2
    exit 1
}

node_home=${XDG_DATA_HOME:-"$HOME/.local/share"}/unkernel-multiuser/node24

find_node() {
    if [ -n "${UNKERNEL_NODE:-}" ]; then
        case "$UNKERNEL_NODE" in
            /*) node_binary=$UNKERNEL_NODE ;;
            *) die 'UNKERNEL_NODE must be an absolute path.' ;;
        esac
    elif [ -x "$node_home/bin/node" ]; then
        node_binary=$node_home/bin/node
    else
        node_binary=$(command -v node) || return 1
    fi
    "$node_binary" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null
}

prepare_state_dir() {
    UNKERNEL_STATE_DIR=${UNKERNEL_STATE_DIR:-"${XDG_STATE_HOME:-"$HOME/.local/state"}/unkernel-multiuser"}
    case "$UNKERNEL_STATE_DIR" in
        /*) ;;
        *) die 'UNKERNEL_STATE_DIR must be an absolute path.' ;;
    esac
    (umask 077 && mkdir -p "$UNKERNEL_STATE_DIR")
    export UNKERNEL_STATE_DIR
}
