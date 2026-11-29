<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
<!-- Copyright (C) 2026 unkernel contributors -->

# unkernel for multiuser

The web server manages accounts and persistent data disks. Linux runs inside each signed-in browser. Every account uses the Debian base image by default, with a separate writable disk for its files, packages, and settings.

## Install

```sh
git clone https://github.com/kimws/unkernel-for-multiuser.git
cd unkernel-for-multiuser
./install.sh
./start-server.sh
```

The GitHub repository is private. The account cloning it needs repository access. The installer prompts for the initial `admin` password when creating the administrator. Enter the bootstrap password provided by the operator. The server requires changing it at first sign-in before opening the desktop or the administrator panel.

See the [installation guide](multiuser-install.md) for Linux dependencies, macOS LaunchAgent, Linux systemd, reverse proxies, and updates.

## Use the server

1. Open http://127.0.0.1:8080/ and choose **Create an account**. Enter a user name, login ID, email, and password. The login ID is case-insensitive. Email is kept with the account profile.
2. After sign-in, the browser boots the guest with the account's saved data disk. A new account starts from the kernel's bundled disk template. The same account can restore from another browser or computer.
3. Open the account menu to change your password. Enter the current password and confirm the new password. The password must be at least 10 characters.
4. Use **Sign out** when finished. The browser asks Linux to power off, waits for shutdown and the final server upload, then signs out. If the upload fails, retry from the account menu. The stopped guest's disk remains available to export from **Settings → Storage** in that tab.
5. To remove your account, choose **Delete account** and confirm your password. Linux powers off and the server removes your account, disk and sessions. Separately exported files and any operator backups are managed where those copies were created. The built-in administrator is retained.

The administrator panel shows each user's name, login ID, email, role, and saved disk name, compressed size, capacity, revision and update time. The panel shows disk metadata. Disk downloads use the signed-in account's own disk endpoint.

The browser also sends a checkpoint every minute while Linux is running. A forced tab close or interrupted network can lose changes made after the last successful checkpoint. Open one desktop per account for editing. A stale upload from another browser is rejected if the saved revision has changed. Export that browser's data disk before closing its tab to preserve its copy.

## Data and compatibility

- The server keeps account records and sparse gzip disk images in the configured state directory. The same directory survives application upgrades and host restarts.
- Account desktops boot as fresh Linux sessions with the saved disk. The running process and memory state are discarded at power-off. Upstream pause and resume remain available in standalone mode.
- Guest HTTP preview documents are isolated from the account website. Guest apps that depend on a shared browser origin, including the preview's BroadcastChannel-based WebSocket relay, can require standalone mode.
- Set `UNKERNEL_ACCOUNTS=0` on the foreground server to use upstream single-user behavior with browser storage.

Operators can back up the state directory while the service is stopped and restore it to the same configured location. Keep access and retention for these backups aligned with the account data they contain.
