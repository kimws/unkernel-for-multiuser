<h1 align="center"><img alt="unkernel for multiuser" src="assets/logo-wordmark-multiuser.svg" width="440"></h1>

<p align="center">
  <b>Self-Hosted Multiuser Web Server &amp; Account-Backed Linux Desktop on WebAssembly</b><br>
  <b>WebAssembly 기반 셀프호스팅 멀티유저 리눅스 데스크톱 웹 서버</b>
</p>

<p align="center">
  <a href="#english"><b>English</b></a> ·
  <a href="#한국어"><b>한국어</b></a> ·
  <a href="#license--라이선스"><b>License / 라이선스</b></a> ·
  <a href="docs/multiuser.md">Multiuser Guide</a> ·
  <a href="docs/multiuser-install.md">Installation</a> ·
  <a href="https://github.com/pithings/unkernel">Upstream unkernel</a>
</p>

---

<a id="english"></a>

## English

### Overview

**unkernel-for-multiuser** is a self-hosted multiuser distribution of **[pithings/unkernel](https://github.com/pithings/unkernel)**. Each signed-in user runs an unmodified `aarch64` Linux desktop (Debian 13 / Alpine 3.24) inside their browser while the host server manages accounts, sessions, same-origin networking, and isolated persistent Linux disk images (`.kwsparse.gz`).

> **Looking for kernel internals, architecture, benchmarks, JS SDK, CLI, or GPU/media acceleration?**
> Everything about the underlying WebAssembly Linux 7.x kernel, `kwemu` AArch64 emulator/JIT, benchmarks, Node CLI, SDK API, WebGL/Vulkan/VA-API, and building the kernel from source is already documented upstream at **[github.com/pithings/unkernel](https://github.com/pithings/unkernel)**. This README focuses specifically on what **unkernel-for-multiuser** adds and fixes for real-world self-hosted multiuser deployments.

### What This Repository Solves Beyond Upstream

#### 1. Fixing Self-Hosted `apt update` / `apt install` Failures

When self-hosting upstream `pithings/unkernel` directly on your own Ubuntu/Linux or macOS server, guest networking and Debian package installation (`apt update`, `apt install`) fail for three origin-restricted reasons:

| Upstream Self-Hosting Problem | How `unkernel-for-multiuser` Solves It |
| --- | --- |
| **Public Wisp relay rejects non-`unkernel.dev` origins**: Upstream connects to a public Wisp WebSocket relay that only allows `https://unkernel.dev`, breaking general guest TCP access on self-hosted domains. | Bundles a **same-origin Wisp proxy (`/wisp/`)** (`deploy/wisp-preload.mjs`, `deploy/wisp-server.mjs`) inside the web server and builds the frontend with `KW_WISP=/wisp/`. |
| **`apt update` gets `503` on `deb.debian.org` (CORS preflight)**: Upstream maps `deb.debian.org` to `https://mirror.unkernel.dev/deb` via browser `fetch()`. Because `apt update` sends `If-Modified-Since` / `If-None-Match` headers, browsers trigger a CORS preflight that `mirror.unkernel.dev` rejects for third-party origins. | When a same-origin `/wisp/` proxy is configured (`web/src/config.ts`), the `deb.debian.org` → `mirror.unkernel.dev/deb` shortcut is disabled so `apt` talks **directly to official `deb.debian.org`** over `/wisp/`. Additionally, `js/core/net-fetch.ts` retries failed/`502`/`503` `fetchRoutes` requests without preflight-triggering headers (`If-Modified-Since`, `If-None-Match`, `Range`). |
| **`apt install` fails on `.deb` filenames containing `+` or `~`**: `mirror.unkernel.dev/deb` rejects URL-encoded `+` (`%2b`) and `~` (`%7e`) package paths from non-`unkernel.dev` origins, breaking many Debian packages. | Routing `deb.debian.org` directly through the same-origin `/wisp/` proxy eliminates the `mirror.unkernel.dev` origin restriction completely, so `apt update` and `apt install` work out of the box on self-hosted servers. |

#### 2. Multiuser Accounts & Separated Account Controls

- **Account lifecycle**: Sign up, sign in, session cookies, and a built-in `admin` account with mandatory first-login password change.
- **Clearly separated actions** in both the Account menu and the top-bar Control Center:
  - **Sign out**: lets you choose **Save image and sign out** (flushes open interactive shells and filesystem buffers, powers off Linux cleanly, uploads the latest disk image with live progress, and signs out), **Sign out without saving** (2-step confirmation to stop immediately without uploading), or **Download disk image (`.kwsparse.gz`)** for a local backup before signing out.
  - **Change password**: dedicated dialog that updates the password and invalidates other active sessions.
  - **Delete account**: verifies the current password on the server *before* stopping the running Linux VM, then permanently removes the account, sessions, and stored disk image.
  - **Users and data disks (admin)**: inspects registered users and their disk metadata (file name, compressed size, capacity, revision, and last saved timestamp).

#### 3. Reliable Server-Backed Persistent Disks

- **Isolated per-user storage**: Each account gets its own writable ext4 overlay disk stored as a sparse gzip archive (`.kwsparse.gz`) under `~/.local/state/unkernel-multiuser` (configurable).
- **No lost shell history or uncommitted writes on sign-out**: Sends `SIGHUP` to interactive shells and runs `sync` before `/usr/local/sbin/poweroff` so `~/.bash_history` and recently edited files are flushed into the disk image before upload.
- **No `412` revision lockouts after dropped connections**: Uses `X-Unkernel-Next-Revision` for idempotent disk uploads, so retrying an upload whose previous response was lost never leaves the client stuck.
- **Large disks behind reverse proxies**: Automatically switches to **24 MiB chunked uploads** when a disk archive exceeds single-request proxy limits (such as Cloudflare Tunnel's 100 MB limit).
- **Smart checkpoints & tab-close guard**: Tracks actual disk writes (`writeSeq`) to skip redundant idle uploads, flushes on tab hide (`visibilitychange`), and keeps `beforeunload` active until the final sign-out upload completes.

#### 4. Host Deployment & HTTPS Reverse-Proxy Support

- **One-command setup & OS services**: `./install.sh`, `./start-server.sh [restart]`, `./stop-server.sh`, and `./service.sh install|status|restart|remove` for Linux `systemd` and macOS `LaunchAgent`.
- **Reverse-proxy ready**: Handles same-host `X-Forwarded-Proto: https` (Cloudflare Tunnel, Nginx, Caddy, etc.) cleanly for secure session cookies and WebSocket upgrades.
- **Standalone fallback**: Run with `UNKERNEL_ACCOUNTS=0` to disable multiuser accounts and use upstream single-user browser IndexedDB mode.

### Quick Start

```sh
git clone https://github.com/kimws/unkernel-for-multiuser.git
cd unkernel-for-multiuser
./install.sh
./start-server.sh
```

Open `http://127.0.0.1:8080/` in a JSPI-capable browser.

To run as a background OS service (Linux `systemd` or macOS `LaunchAgent`):

```sh
./service.sh install   # register and start
./service.sh status    # check status
./service.sh restart   # restart after updates
./service.sh remove    # unregister (keeps account data)
```

### Supported Browsers

| Browser | Status |
| --- | --- |
| Chrome / Edge 137+ (desktop and Android) | Supported |
| Firefox 153+ | Supported |
| Safari 27+ (macOS, iOS, iPadOS 27+) | Supported |

*(Requires WebAssembly JSPI — `WebAssembly.Suspending` / `WebAssembly.promising`.)*

### Documentation

- [Multiuser User Guide](docs/multiuser.md) — accounts, disk persistence, and backup workflow
- [Installation & Deployment Guide](docs/multiuser-install.md) — Node.js 24, `systemd` / `LaunchAgent`, reverse proxies, and upgrades
- [Multiuser Automation Guide](docs/multiuser-agent.md) — test and build entry points
- [Upstream unkernel](https://github.com/pithings/unkernel) — Linux wasm kernel internals, benchmarks, JS SDK, CLI, and source builds

### Upstream Credits

Built on **[unkernel](https://github.com/pithings/unkernel)** by [Pooya Parsa](https://github.com/pi0) and unkernel contributors, along with [wland](https://github.com/pithings/wland), [wterm](https://wterm.dev/), [Alpine Linux](https://alpinelinux.org/), [Debian](https://www.debian.org/), [Wisp](https://github.com/MercuryWorkshop/wisp-protocol), [React](https://react.dev/), [Vite](https://vite.dev/), and [Nitro](https://nitro.build/).

---

<a id="한국어"></a>

## 한국어

### 개요

**unkernel-for-multiuser**는 **[pithings/unkernel](https://github.com/pithings/unkernel)**을 기반으로 한 **셀프호스팅 멀티유저 리눅스 데스크톱 웹 서버**입니다. 각 사용자는 로그인 후 자신의 브라우저에서 무수정 `aarch64` 리눅스 데스크톱(Debian 13 / Alpine 3.24)을 실행하고, 호스트 서버가 사용자 계정, 인증 세션, 동일 출처 네트워크 프록시, 그리고 계정별 영구 디스크 이미지(`.kwsparse.gz`)를 관리합니다.

> **커널 내부 구조, 벤치마크, JS SDK, CLI, WebGL/Vulkan/VA-API, 커널 소스 빌드가 궁금하신가요?**
> WebAssembly용 Linux 7.x 커널, `kwemu` AArch64 에뮬레이터/JIT, 성능 측정, SDK API 등 업스트림 공통 내용은 **[github.com/pithings/unkernel](https://github.com/pithings/unkernel)**에 이미 자세히 문서화되어 있으므로 해당 저장소를 참고해 주세요. 이 문서는 **unkernel-for-multiuser가 멀티유저 기능 외에 셀프호스팅 환경에서 어떤 문제들을 해결했는지**를 중심으로 설명합니다.

### 업스트림(`pithings/unkernel`) 대비 해결한 문제점

#### 1. 셀프호스팅 환경에서 `apt update` / `apt install` 실패 문제 해결

오리지널 `pithings/unkernel`을 Ubuntu/Linux나 macOS 서버에 직접 설치해 실행하면, 게스트 셸에서 `apt update` / `apt install`을 실행할 때 다음 3가지 출처(Origin) 제한 문제로 인해 Debian 저장소 접근에 실패합니다:

| 오리지널 셀프호스팅 시 발생하던 문제 | `unkernel-for-multiuser`의 해결 방식 |
| --- | --- |
| **공개 Wisp 중계 서버의 오리진 차단**: 업스트림 기본 Wisp WebSocket 프록시는 `https://unkernel.dev` 오리진만 허용하므로, 자체 도메인/로컬 서버에서는 게스트 외부 TCP 통신이 막힙니다. | 웹 서버에 **동일 출처 내장 Wisp 프록시(`/wisp/`)**(`deploy/wisp-preload.mjs`, `deploy/wisp-server.mjs`)를 통합하고, 프론트엔드를 `KW_WISP=/wisp/`로 빌드합니다. |
| **`apt update` 시 `deb.debian.org` `503` 오류 (CORS preflight 차단)**: 업스트림은 `deb.debian.org`를 브라우저 `fetch()`로 `https://mirror.unkernel.dev/deb`에 연결합니다. `apt update`가 `If-Modified-Since` / `If-None-Match` 헤더를 보내면 CORS preflight가 발생하고, `mirror.unkernel.dev`가 외부 오리진 요청을 거부해 `503`이 반환됩니다. | 동일 출처 `/wisp/` 프록시를 사용할 때(`web/src/config.ts`) `deb.debian.org` → `mirror.unkernel.dev/deb` 우회 경로를 비활성화하여 **`apt`가 `/wisp/`를 통해 공식 `deb.debian.org`에 직접 접속**하도록 변경했습니다. 또한 `js/core/net-fetch.ts`에서 `fetchRoutes` 요청이 실패하거나 `502`/`503`을 받으면 preflight 유발 헤더(`If-Modified-Since`, `If-None-Match`, `Range`)를 제거해 자동 재시도합니다. |
| **`apt install` 시 `+`, `~`가 포함된 `.deb` 파일 다운로드 실패**: `mirror.unkernel.dev/deb`는 `unkernel.dev` 외 오리진에서 `%2b`(`+`), `%7e`(`~`)가 포함된 Debian 패키지 경로를 거부해 다수 패키지 설치가 실패합니다. | `deb.debian.org` 트래픽을 자체 `/wisp/` 프록시로 직접 연결함으로써 `mirror.unkernel.dev` 오리진 제한을 완전히 해소했고, 셀프호스팅 서버에서도 `apt update`와 `apt install`이 정상 동작합니다. |

#### 2. 멀티유저 계정 관리 및 기능 분리

- **계정 수명 주기**: 회원가입, 로그인, 세션 쿠키 관리, 최초 로그인 시 비밀번호 변경이 강제되는 기본 관리자(`admin`) 계정을 제공합니다.
- **명확히 분리된 계정 UI** (우측 상단 계정 메뉴 및 상단 바 Control Center):
  - **Sign out (로그아웃)**: **Save image and sign out**(대화형 셸과 파일시스템 버퍼를 플러시하고 리눅스를 정상 종료한 뒤 최신 디스크 이미지를 실시간 진행률과 함께 서버에 업로드하고 로그아웃), **Sign out without saving**(2단계 확인 후 저장 없이 즉시 로그아웃), 그리고 로그아웃 전 로컬 `.kwsparse.gz` 디스크 이미지 다운로드 기능을 제공합니다.
  - **Change password (패스워드 변경)**: 전용 대화상자에서 비밀번호를 변경하고, 해당 계정의 다른 활성 세션을 모두 만료합니다.
  - **Delete account (사용자 삭제)**: 실행 중인 리눅스 VM을 멈추기 **전에** 서버에서 현재 비밀번호를 먼저 검증한 뒤 계정·세션·저장된 디스크 이미지를 영구 삭제합니다.
  - **Users and data disks (관리자 패널)**: 등록된 모든 사용자와 디스크 메타데이터(파일명, 압축 크기, 디스크 용량, 리비전, 최종 저장 시각)를 조회합니다.

#### 3. 서버 기반 영구 디스크 저장 신뢰성 강화

- **계정별 격리 저장소**: 각 사용자는 서버 상태 디렉터리(기본값 `~/.local/state/unkernel-multiuser`)에 격리된 쓰기 가능 ext4 오버레이 디스크(`.kwsparse.gz`)를 할당받습니다.
- **로그아웃 시 셸 히스토리 및 최신 파일 유실 방지**: `/usr/local/sbin/poweroff` 전에 대화형 셸에 `SIGHUP`을 보내고 `sync`를 수행하여 `~/.bash_history`와 열린 파일 변경 사항이 디스크 이미지에 확실히 기록된 뒤 업로드합니다.
- **응답 유실 시 `412` 리비전 잠김 방지**: `X-Unkernel-Next-Revision` 기반 멱등(idempotent) 업로드를 적용해 네트워크 응답이 중간에 끊겨 재시도하더라도 영구 `412` 충돌에 빠지지 않습니다.
- **리버스 프록시 환경의 대용량 디스크 업로드**: 디스크 크기가 단일 요청 제한을 넘으면 자동으로 **24 MiB 단위 분할 업로드(chunked upload)**로 전환해 Cloudflare Tunnel(100 MB 제한) 같은 프록시 뒤에서도 안정적으로 저장됩니다.
- **불필요한 업로드 제거 및 탭 이탈 보호**: 실제 디스크 쓰기(`writeSeq`)가 있을 때만 백그라운드 체크포인트를 수행하고, 탭 숨김(`visibilitychange`) 시 자동 플러시하며, 최종 로그아웃 업로드가 끝날 때까지 `beforeunload` 경고를 유지합니다.

#### 4. 호스트 배포 및 HTTPS 리버스 프록시 지원

- **간편 설치 및 OS 서비스 등록**: `./install.sh`, `./start-server.sh [restart]`, `./stop-server.sh`, 그리고 Linux `systemd` / macOS `LaunchAgent`용 `./service.sh install|status|restart|remove`를 제공합니다.
- **리버스 프록시 호환**: Cloudflare Tunnel, Nginx, Caddy 등 TLS 종단 리버스 프록시 뒤에서 `X-Forwarded-Proto: https`를 인식해 보안 세션 쿠키와 WebSocket 업그레이드가 정상 동작합니다.
- **단독 모드 전환**: `UNKERNEL_ACCOUNTS=0`으로 실행하면 멀티유저 계정을 비활성화하고 기존 브라우저 IndexedDB 단독 모드로 동작합니다.

### 빠른 시작

```sh
git clone https://github.com/kimws/unkernel-for-multiuser.git
cd unkernel-for-multiuser
./install.sh
./start-server.sh
```

JSPI를 지원하는 브라우저에서 `http://127.0.0.1:8080/`에 접속합니다.

백그라운드 OS 서비스(Linux `systemd` 또는 macOS `LaunchAgent`)로 등록해 운영하려면:

```sh
./service.sh install   # 서비스 등록 및 시작
./service.sh status    # 서비스 상태 확인
./service.sh restart   # 업데이트 후 서비스 재시작
./service.sh remove    # 서비스 해제 (계정 및 디스크 데이터는 유지)
```

### 지원 브라우저

| 브라우저 | 지원 여부 |
| --- | --- |
| Chrome / Edge 137+ (데스크톱 및 Android) | 지원 |
| Firefox 153+ | 지원 |
| Safari 27+ (macOS, iOS, iPadOS 27+) | 지원 |

*(WebAssembly JSPI — `WebAssembly.Suspending` / `WebAssembly.promising` 지원이 필요합니다.)*

### 문서 안내

- [멀티유저 사용 가이드](docs/multiuser.md) — 계정, 디스크 영속성, 백업/복구 방법
- [설치 및 배포 가이드](docs/multiuser-install.md) — Node.js 24, `systemd` / `LaunchAgent`, 리버스 프록시, 업데이트 절차
- [개발 및 자동화 가이드](docs/multiuser-agent.md) — 테스트, 타입체크, 프로덕션 빌드 명령
- [업스트림 unkernel](https://github.com/pithings/unkernel) — Linux wasm 커널 내부 구조, 벤치마크, JS SDK, CLI, 커널 소스 빌드

### 크레딧

이 프로젝트는 [Pooya Parsa](https://github.com/pi0)와 기여자들이 만든 **[unkernel](https://github.com/pithings/unkernel)**을 기반으로 하며, [wland](https://github.com/pithings/wland), [wterm](https://wterm.dev/), [Alpine Linux](https://alpinelinux.org/), [Debian](https://www.debian.org/), [Wisp](https://github.com/MercuryWorkshop/wisp-protocol), [React](https://react.dev/), [Vite](https://vite.dev/), [Nitro](https://nitro.build/) 등의 오픈소스 프로젝트를 사용합니다.

---

<a id="license--라이선스"></a>

## License / 라이선스

This project is open source and follows the licensing structure of upstream **unkernel**:

| Area / 영역 | License / 라이선스 | File / 참고 |
| --- | --- | --- |
| Core project, emulator (`src/`), guest scripts, deployment scripts (`install.sh`, `start-server.sh`, `stop-server.sh`, `service.sh`, `deploy/`), docs | **GPL-2.0-or-later** | [LICENSE](LICENSE) |
| JavaScript SDK, web application, multiuser web server (`js/`, `web/`, SDK & account tests) | **MIT** | [LICENSE-MIT](LICENSE-MIT) |
| Linux kernel patches (`kernel/patches/linux`) and `kernel/tools/fake-llvm` | **GPL-2.0-only** | [LICENSE](LICENSE) |
| LLVM patches (`kernel/patches/llvm`) | **Apache-2.0 WITH LLVM-exception** | — |
| Third-party components & notices (busybox, virglrenderer, naga, distro packages, etc.) | Respective upstream licenses | [THIRD-PARTY.md](THIRD-PARTY.md) (`/licenses.md`) |

- **English**: Unless a file specifies a different SPDX identifier, this repository is licensed under **GPL-2.0-or-later** ([LICENSE](LICENSE)). The JavaScript SDK, browser desktop, and multiuser web server code under `js/`, `web/`, and `test/` are licensed under the **MIT License** ([LICENSE-MIT](LICENSE-MIT)). Third-party notices are listed in [THIRD-PARTY.md](THIRD-PARTY.md) and served on the web application at `/licenses.md`.
- **한국어**: 개별 파일의 SPDX 헤더에 별도 표시가 없는 한 이 저장소는 **GPL-2.0-or-later**([LICENSE](LICENSE)) 라이선스를 따릅니다. `js/`, `web/`, `test/` 하위의 JavaScript SDK, 웹 데스크톱, 멀티유저 웹 서버 코드는 **MIT 라이선스**([LICENSE-MIT](LICENSE-MIT))가 적용됩니다. 서드파티 오픈소스 고지는 [THIRD-PARTY.md](THIRD-PARTY.md) 및 웹 서비스의 `/licenses.md` 경로에서 확인할 수 있습니다.
