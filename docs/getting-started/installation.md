# Installation — Prerequisites

> Stub — filled in GSK-M01 (GSK-001/GSK-106). This file is the authoritative prerequisite list.

## Required

* Windows 10/11 64-bit
* MSVC 2022 (Build Tools 17.6+)
* Qt 6.6+ (via `vcpkg` or Qt Online Installer)
* CMake 3.27+, Ninja, `vcpkg`
* Node 22.13+ only if verifying parity against `backend/` (`npm test`)
* Python 3.10+ only for legacy `bot/` comparison

## Optional

* PostgreSQL 15+ + `libpq` for `postgresql` provider
* Redis 6.2+ if using `CRAWLER_REDIS_URL` multi-worker mode

## Clean Build

```powershell
vcpkg install
cmake --preset release
cmake --build --preset release
ctest --preset release
```

See `operations/build.md` for presets.
