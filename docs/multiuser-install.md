<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
<!-- Copyright (C) 2026 unkernel contributors -->

# Install the multiuser web server

Clone this repository and run the commands from its root. The web build uses a compatible kernel and Debian images from the upstream unkernel release mirror. It needs internet access to install the web dependencies and fetch the release metadata. Browsers also need access to the mirror when booting the default build.

## Install and run on macOS or x86-64 Linux

```sh
./install.sh
./start-server.sh
```

`./stop-server.sh` stops whatever is listening on `PORT` (the default is `8080`). `./start-server.sh restart` stops the foreground server from this checkout and starts it again. Run either from another terminal while the server occupies the first.

The server also answers `/wisp/` on the same port. That is the guest's TCP proxy, and it starts and stops with the web server, including a LaunchAgent or systemd service. The page build points the guest at it, so `apt` reaches `deb.debian.org` directly. The public proxy refuses any other page, and the CORS package mirror rejects Debian filenames that contain `+` or `~`.

Open [http://127.0.0.1:8080/](http://127.0.0.1:8080/) and log in as `admin` with the initial password supplied during installation. Change that password under account settings. The installer prompts for the initial password only when the administrator has yet to be initialized. For unattended installation, supply `UNKERNEL_ADMIN_PASSWORD` through your secret manager or process environment. The service does not need this variable after initialization.

The installer uses Node.js 24 or newer with npm. If these are unavailable, it installs and checksums an official Node.js 24 binary in `${XDG_DATA_HOME:-$HOME/.local/share}/unkernel-multiuser/node24`. This works on x86-64 Linux with glibc and on Intel and Apple silicon Macs. Other compatible hosts can supply Node.js and npm separately. On a minimal Debian, Ubuntu, Fedora, or Arch Linux system, use `./install.sh --system-packages` to install the download and extraction utilities through the system package manager. Git must be available to clone the repository.

The initial state directory is `${XDG_STATE_HOME:-$HOME/.local/state}/unkernel-multiuser`. The account database and user disk images are kept in this directory. Set `UNKERNEL_STATE_DIR` to an absolute path to use a different location. Use that same path for installation, foreground startup, and service registration. `UNKERNEL_DISK_LIMIT_MIB` controls the maximum size of an uploaded disk image. The default is 512 MiB.

The build pins the release `v0.2.0-261128-df6d726` when a local kernel build is unavailable. Set `KW_KERNEL_RELEASE` to select another compatible upstream release. The existing `KW_KERNEL` and `KW_DISTROS` build settings can point to a local bundle and local images.

## Register the service

Stop any foreground copy before registering the service. Run these commands as the account that should run the server.

```sh
./service.sh install
./service.sh status
./service.sh restart
./service.sh remove
```

On macOS the LaunchAgent starts when the operating-system user signs in. Register it from that user's logged-in macOS session. The agent writes logs to `service.stdout.log` and `service.stderr.log` in the state directory. [Apple's launchd guide](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)

On Linux the systemd service starts at boot under the user who registered it. The script uses `sudo` to manage the unit and expects the repository, Node installation, and state directory to be accessible to that user after boot. Use `journalctl -u unkernel-multiuser.service` to view its logs. [systemd service documentation](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)

The `remove` command stops and unregisters the service. To update, pull the new source, run `./install.sh`, then `./service.sh restart`. Run `./service.sh install` again to change the service's configuration.

## Access from another computer

The server listens on loopback port 8080 by default. For remote access, put it behind an HTTPS reverse proxy and set `UNKERNEL_ORIGIN` to the public origin. The proxy should forward the entire site to the server and accept uploads up to the configured disk image limit.

```sh
PORT=8090 UNKERNEL_ORIGIN=https://linux.example.com ./service.sh install
```

In this example the proxy forwards to `http://127.0.0.1:8090`. The browser opens `https://linux.example.com`. To use an existing Node.js binary with an absolute path, supply `UNKERNEL_NODE` at installation and service registration.
