<h1 align="center"><img alt="unkernel" src="assets/logo-wordmark.svg" width="400"></h1>

<p align="center">
  <b>Multiuser Web Server &amp; Account-Backed Linux Desktop on WebAssembly</b><br>
  <b>WebAssembly 기반 멀티유저 리눅스 데스크톱 웹 서버</b>
</p>

<p align="center">
  <a href="#english"><b>English</b></a> ·
  <a href="#한국어"><b>한국어</b></a> ·
  <a href="#license--라이선스"><b>License / 라이선스</b></a> ·
  <a href="docs/multiuser.md">Multiuser Guide</a> ·
  <a href="docs/multiuser-install.md">Installation</a>
</p>

---

<a id="english"></a>

## English

### Overview

**unkernel-for-multiuser** is a multiuser web server built on top of **[unkernel](https://github.com/pithings/unkernel)** — a real Linux 7.x kernel compiled to a single WebAssembly module with a real MMU, running unmodified `aarch64` Linux user space (Debian 13 / Alpine 3.24) inside the browser.

Each signed-in user runs their own Linux desktop in the browser while the host server manages user accounts, authentication sessions, and isolated persistent Linux disk images (`.kwsparse.gz`).

### Key Features

- **Multiuser Account System**
  - Sign up, sign in, and built-in `admin` account with mandatory first-login password change.
  - Separated account controls in the Account menu and top-bar Control Center:
    - **Save and sign out**: flushes open shell history (`~/.bash_history`) and files, powers off Linux cleanly, uploads the final disk image with live progress, and signs out (with retry, local `.kwsparse.gz` export, and discard fallbacks on upload failure).
    - **Change password**: dedicated password update dialog that invalidates other active sessions.
    - **Delete account**: verifies the current password on the server before stopping the desktop and permanently removes the account, sessions, and saved disk image.
    - **Administrator panel**: inspects all registered accounts and their saved disk metadata (file name, compressed size, capacity, revision, and last saved time).
- **Server-Backed Persistent Data Disks**
  - Each user receives an isolated writable ext4 overlay disk stored as a sparse gzip archive in the server state directory (`~/.local/state/unkernel-multiuser` by default).
  - Automatic background checkpoints when disk writes occur, tab-hide flushing, `beforeunload` protection until final upload completes, idempotent revision tracking (`X-Unkernel-Next-Revision`), and automatic 24 MiB chunked uploads for large disks behind reverse proxies (such as Cloudflare Tunnel).
- **Built-in Same-Origin Wisp Proxy (`/wisp/`)**
  - Serves guest TCP networking directly from the same origin so `apt` and internet access work without external origin restrictions.
- **Host Deployment & Standalone Mode**
  - One-command setup (`./install.sh`), foreground control (`./start-server.sh`, `./stop-server.sh`), OS service management (`./service.sh` for Linux `systemd` and macOS `LaunchAgent`), and HTTPS reverse-proxy support.
  - Set `UNKERNEL_ACCOUNTS=0` to run in upstream standalone single-user mode with browser IndexedDB storage.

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

### Documentation & Source Build

- [Multiuser User Guide](docs/multiuser.md) — accounts, disk persistence, and backup workflow
- [Installation & Deployment Guide](docs/multiuser-install.md) — Node.js 24, `systemd` / `LaunchAgent`, reverse proxies, and upgrades
- [Multiuser Automation Guide](docs/multiuser-agent.md) — test and build entry points
- [Kernel Guide](kernel/README.md) & [Guest Image Guide](guest/README.md) — building the upstream Linux wasm kernel and distro images from source (`./setup.sh`)

### Upstream Credits

Built on **[unkernel](https://github.com/pithings/unkernel)** by [Pooya Parsa](https://github.com/pi0) and unkernel contributors, along with [wland](https://github.com/pithings/wland), [wterm](https://wterm.dev/), [Alpine Linux](https://alpinelinux.org/), [Debian](https://www.debian.org/), [Wisp](https://github.com/MercuryWorkshop/wisp-protocol), [React](https://react.dev/), [Vite](https://vite.dev/), and [Nitro](https://nitro.build/).

---

<a id="한국어"></a>

## 한국어

### 개요

**unkernel-for-multiuser**는 **[unkernel](https://github.com/pithings/unkernel)**(실제 MMU를 갖춘 WebAssembly용 Linux 7.x 커널, 브라우저 내에서 무수정 `aarch64` Debian 13 / Alpine 3.24 실행)을 기반으로 구축된 **멀티유저 웹 서버 및 계정별 영구 리눅스 데스크톱 서비스**입니다.

각 사용자는 로그인 후 자신의 브라우저에서 독립된 리눅스 데스크톱을 실행하며, 호스트 서버가 사용자 계정, 인증 세션, 그리고 계정별 영구 디스크 이미지(`.kwsparse.gz`)를 안전하게 관리합니다.

### 주요 기능

- **멀티유저 계정 관리**
  - 회원가입, 로그인, 최초 로그인 시 비밀번호 변경이 강제되는 기본 관리자(`admin`) 계정을 제공합니다.
  - 우측 상단 계정 메뉴 및 상단 바 Control Center에서 주요 기능이 명확히 분리되어 있습니다:
    - **Save and sign out (저장 및 로그아웃)**: 대화형 셸 히스토리(`~/.bash_history`)와 파일을 플러시하고 리눅스를 정상 종료한 뒤, 최신 디스크 이미지를 업로드 진행률과 함께 서버에 저장하고 로그아웃합니다. 업로드 실패 시 재시도, 로컬 `.kwsparse.gz` 내보내기, 저장 없이 로그아웃(2단계 확인) 복구 옵션을 제공합니다.
    - **Change password (패스워드 변경)**: 비밀번호 변경 전용 대화상자에서 변경하며, 해당 계정의 다른 활성 세션을 모두 만료합니다.
    - **Delete account (사용자 삭제)**: 서버에서 현재 비밀번호를 먼저 검증한 뒤 데스크톱을 종료하고 계정·세션·저장된 디스크 이미지를 영구 삭제합니다.
    - **Users and data disks (관리자 패널)**: 등록된 모든 사용자 정보와 디스크 메타데이터(파일명, 압축 크기, 디스크 용량, 리비전, 최종 저장 시각)를 조회합니다.
- **서버 기반 영구 데이터 디스크**
  - 사용자마다 격리된 쓰기 가능 ext4 오버레이 디스크를 서버 상태 디렉터리(기본값 `~/.local/state/unkernel-multiuser`)에 sparse gzip 아카이브로 저장합니다.
  - 디스크 쓰기가 발생한 경우에만 주기적 백그라운드 체크포인트 및 탭 숨김 시 자동 저장을 수행하며, 최종 업로드 완료 전까지 `beforeunload` 탭 이탈 경고를 유지합니다.
  - `X-Unkernel-Next-Revision` 기반 **멱등(idempotent) 리비전 재시도**와 24 MiB 단위 **분할 업로드(chunked upload)**를 지원해 Cloudflare Tunnel 등 리버스 프록시 환경에서도 대용량 디스크가 안정적으로 저장됩니다.
- **동일 출처 내장 Wisp 프록시 (`/wisp/`)**
  - 서버 자체 `/wisp/` 엔드포인트로 게스트 TCP 네트워크를 중계하므로 외부 오리진 제한 없이 게스트 내부 `apt` 및 인터넷을 바로 사용할 수 있습니다.
- **호스트 배포 및 단독 모드**
  - 설치 스크립트(`./install.sh`), 포그라운드 실행/중지/재시작(`./start-server.sh`, `./stop-server.sh`), OS 서비스 등록(`./service.sh`, Linux `systemd` / macOS `LaunchAgent`), 리버스 프록시 HTTPS 로그인 지원.
  - `UNKERNEL_ACCOUNTS=0`으로 실행하면 브라우저 IndexedDB를 사용하는 기존 단독 사용자(standalone) 모드로 동작합니다.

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
- [커널 문서](kernel/README.md) 및 [게스트 이미지 문서](guest/README.md) — 업스트림 Linux wasm 커널 및 배포판 이미지 소스 빌드 (`./setup.sh`)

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
