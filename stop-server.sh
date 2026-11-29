#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 unkernel contributors

set -eu

PORT=${PORT:-8080}

case "$(uname -s)" in
    Darwin)
        if command -v launchctl >/dev/null 2>&1 && launchctl print "gui/$(id -u)/local.unkernel.multiuser" >/dev/null 2>&1; then
            printf '%s\n' 'The server is managed by launchd (local.unkernel.multiuser). Run ./service.sh remove to stop it, or ./service.sh restart to restart it.' >&2
            exit 1
        fi
        ;;
    Linux)
        if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet unkernel-multiuser.service 2>/dev/null; then
            printf '%s\n' 'The server is managed by systemd (unkernel-multiuser.service). Run ./service.sh remove to stop it, or ./service.sh restart to restart it.' >&2
            exit 1
        fi
        ;;
esac

if command -v lsof >/dev/null 2>&1; then
    pids=$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null || true)
elif command -v ss >/dev/null 2>&1; then
    pids=$(ss -H -ltnp "sport = :$PORT" 2>/dev/null | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' || true)
elif command -v fuser >/dev/null 2>&1; then
    pids=$(fuser "$PORT/tcp" 2>/dev/null | tr ' ' '\n' | sed -n '/^[0-9][0-9]*$/p' || true)
else
    printf '%s\n' 'lsof, ss, or fuser is required to find the server.' >&2
    exit 1
fi

if [ -z "$pids" ]; then
    printf 'Nothing is listening on port %s.\n' "$PORT"
    exit 0
fi

for pid in $pids; do
    kill -TERM "$pid" 2>/dev/null || true
done
i=0
while [ "$i" -lt 12 ]; do
    alive=0
    for pid in $pids; do
        if kill -0 "$pid" 2>/dev/null; then
            alive=1
        fi
    done
    [ "$alive" = 0 ] && break
    sleep 0.25
    i=$((i + 1))
done
for pid in $pids; do
    if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
    fi
done
sleep 0.25
printf 'Stopped port %s.\n' "$PORT"
