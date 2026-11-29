#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 unkernel contributors

set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$root/deploy/common.sh"

usage() {
    printf '%s\n' 'Usage: ./start-server.sh [restart]' \
        'Run the web server in the foreground.' \
        'restart kills the server already running from this checkout, then starts it in this terminal.'
}

action=start
case "${1:-}" in
    '') ;;
    restart) action=restart ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
esac
[ "$#" -le 1 ] || die 'Run ./start-server.sh --help for usage.'

cd -- "$root/web"

if [ ! -f .output/server/index.mjs ]; then
    printf '%s\n' 'Web build not found. From the repository root, run pnpm build:web or npm run build --prefix web.' >&2
    exit 1
fi

export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-8080}"
find_node || die 'Node.js 24 or newer is required. Run ./install.sh from the repository root.'
prepare_state_dir

pidfile=$UNKERNEL_STATE_DIR/foreground.pid

real_path() {
    "$node_binary" -e 'try { process.stdout.write(require("fs").realpathSync(process.argv[1])) } catch { process.stdout.write(process.argv[1]) }' "$1" 2>/dev/null || printf '%s' "$1"
}

process_cwd() {
    cwd=
    if [ -d "/proc/$1" ]; then
        cwd=$(readlink "/proc/$1/cwd" 2>/dev/null || true)
    elif command -v lsof >/dev/null 2>&1; then
        cwd=$(lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)
    fi
    [ -n "$cwd" ] || return 0
    real_path "$cwd"
}

is_our_server() {
    [ "$1" != "$$" ] || return 1
    cmd=$(ps -ww -p "$1" -o args= 2>/dev/null || true)
    case "$cmd" in
        *"$root/deploy/wisp-preload.mjs"*|*"$root/web/.output/server/index.mjs"*) return 0 ;;
    esac
    case "$cmd" in
        *".output/server/index.mjs"*) ;;
        *) return 1 ;;
    esac
    cwd=$(process_cwd "$1")
    web=$(real_path "$root/web")
    [ "$cwd" = "$web" ] || [ "$cwd" = "$(real_path "$root")" ]
}

# This checkout's server, including one started before the pid file existed.
server_pids() {
    ps -ww -A -o pid=,args= 2>/dev/null | while IFS= read -r line; do
        trimmed=${line#"${line%%[![:space:]]*}"}
        pid=${trimmed%%[!0-9]*}
        case "$pid" in
            ''|*[!0-9]*) continue ;;
        esac
        case "$trimmed" in
            *".output/server/index.mjs"*|*"$root/deploy/wisp-preload.mjs"*) ;;
            *) continue ;;
        esac
        if is_our_server "$pid"; then
            printf '%s\n' "$pid"
            ps -ww -A -o pid=,ppid= 2>/dev/null | awk -v parent="$pid" '$2 == parent { print $1 }'
        fi
    done
}

listen_pids() {
    if command -v lsof >/dev/null 2>&1; then
        lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null || true
        return
    fi
    if command -v ss >/dev/null 2>&1; then
        ss -H -ltnp "sport = :$PORT" 2>/dev/null | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' || true
        return
    fi
    if command -v fuser >/dev/null 2>&1; then
        fuser "$PORT/tcp" 2>/dev/null | tr ' ' '\n' | sed -n '/^[0-9][0-9]*$/p' || true
    fi
}

stop_foreground() {
    ours=$(server_pids | awk 'NF && !seen[$0]++')
    for pid in $(listen_pids); do
        case " $ours " in
            *" $pid "*) continue ;;
        esac
        if is_our_server "$pid"; then
            continue
        fi
        die "Port $PORT is used by another process: $pid"
    done
    if [ -z "$ours" ]; then
        printf 'No foreground server from this checkout is running.\n'
    else
        for pid in $ours; do
            kill -TERM "$pid" 2>/dev/null || true
        done
        i=0
        while [ "$i" -lt 20 ]; do
            alive=0
            for pid in $ours; do
                if kill -0 "$pid" 2>/dev/null; then
                    alive=1
                fi
            done
            [ "$alive" = 0 ] && break
            sleep 0.25
            i=$((i + 1))
        done
        for pid in $ours; do
            if kill -0 "$pid" 2>/dev/null; then
                kill -KILL "$pid" 2>/dev/null || true
            fi
        done
        sleep 0.25
        for pid in $ours; do
            if kill -0 "$pid" 2>/dev/null; then
                die "Could not stop process $pid."
            fi
            printf 'Stopped foreground server %s.\n' "$pid"
        done
    fi
    rm -f -- "$pidfile"
    for pid in $(listen_pids); do
        if is_our_server "$pid"; then
            die "Could not stop process $pid."
        fi
        die "Port $PORT is used by another process: $pid"
    done
}

service_active() {
    case "$(uname -s)" in
        Darwin)
            command -v launchctl >/dev/null 2>&1 || return 1
            launchctl print "gui/$(id -u)/local.unkernel.multiuser" >/dev/null 2>&1
            ;;
        Linux)
            command -v systemctl >/dev/null 2>&1 || return 1
            systemctl is-active --quiet unkernel-multiuser.service 2>/dev/null
            ;;
        *) return 1 ;;
    esac
}

if [ "${UNKERNEL_SERVICE:-0}" != 1 ] && service_active; then
    if [ "$action" = restart ]; then
        exec "$root/service.sh" restart
    fi
    die 'The OS service is already running. Run ./service.sh restart to restart it, or ./service.sh remove before starting in the foreground.'
fi

if [ "$action" = restart ]; then
    stop_foreground
else
    for pid in $(listen_pids); do
        if is_our_server "$pid"; then
            die "A server from this checkout is already listening on port $PORT (pid $pid). Run ./start-server.sh restart."
        fi
        die "Port $PORT is used by another process: $pid"
    done
fi

if [ "${UNKERNEL_SERVICE:-0}" != 1 ]; then
    printf '%s\n' $$ > "$pidfile"
fi
# /wisp/ is the guest's TCP proxy. The page build must name it (KW_WISP).
exec "$node_binary" --import "$root/deploy/wisp-preload.mjs" .output/server/index.mjs
