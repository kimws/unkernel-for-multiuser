<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
<!-- Copyright (C) 2026 unkernel contributors -->

# Multiuser automation guide

Start with the repository's [AGENTS.md](../AGENTS.md). This guide covers the multiuser web server and its deployment. The upstream web application, SDK, kernel and guest conventions remain in that file and in `.agents/`.

## Entry points

| Task | Command |
| --- | --- |
| Install dependencies, initialize the admin and build | `./install.sh` |
| Initialize the account store in an unattended install | Set `UNKERNEL_ADMIN_PASSWORD` in the process environment before running `./install.sh` |
| Start in the foreground | `./start-server.sh` |
| Stop the foreground server | `./stop-server.sh` |
| Restart that foreground server | `./start-server.sh restart` |
| Register, check, restart, or remove the OS service | `./service.sh install\|status\|restart\|remove` |
| Run server and block tests | `node --test test/web-accounts.test.ts test/block.test.ts` |
| Check web types | `npm run typecheck --prefix web` |
| Compile production output | `KW_WISP=/wisp/ KW_KERNEL_RELEASE=v0.2.0-261128-df6d726 npm run build --prefix web` |

Use a new temporary `UNKERNEL_STATE_DIR` and a separate port when verifying account functions. Pass actual bootstrap credentials through the process environment or the installer prompt. Keep credentials, cookies, exported disks, database files and test state out of Git.

## Source map

- `web/server/accounts.ts` exposes the Nitro route in production and development. `account-api.ts` validates inputs and sessions. `account-store.ts` owns SQLite and disk metadata. `account-images.ts` validates and streams sparse image uploads.
- `web/src/accounts.ts` binds requests to the browser's current account key. `components/Accounts.tsx` contains the forms and administrator panel. `main.tsx` gates desktop boot until the account is authorized and its disk is ready.
- `web/src/boot.ts` connects account disk checkpoints and orderly power-off. `js/core/worker-serve.ts` can return a final disk export after worker shutdown. Account-mode disks stay in browser memory during execution and persist on the server.
- `install.sh`, `start-server.sh`, `service.sh` and `deploy/` contain host installation and service generation.

## Checks for changes

1. Verify registration, sign-in, password change and the administrator's first-login password change. Test a normal user's inability to access the administrator endpoint.
2. Verify that disk requests require the matching account key. Use the exact quoted ETag for updates and reject updates using a stale revision.
3. In a JSPI-capable browser, sign up, boot Debian, write a file in the guest, sign out and sign in again. Verify that the guest powered off and its file reappeared from the server disk. Delete the test account and verify that its disk and sessions are gone.
4. Check the standalone server with `UNKERNEL_ACCOUNTS=0` when changing common boot, disk or preview code. Keep its existing browser data store intact.
5. Validate service changes on the target host. Check the generated plist with `plutil -lint` or the Linux unit with `systemd-analyze verify`. Keep the service's state directory stable across install, restart and removal.
