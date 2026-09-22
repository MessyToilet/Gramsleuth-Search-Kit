# Installation — Prerequisites

This is the authoritative prerequisite list for building the Qt desktop client
on Windows. The existing web and crawler services have separate runtime needs.

## Required

- Windows 10 or 11, 64-bit
- Visual Studio 2022 or Build Tools 2022 17.6+, with **Desktop development with
  C++** and the Windows SDK
- CMake 3.27 or newer
- Ninja 1.11 or newer
- Git and a vcpkg checkout
- Qt 6.6 or newer, resolved by the checked-in vcpkg manifest

Node.js 22.13+ is needed only when comparing the parity contract against
`backend/`. Python 3.10+ is needed only for the legacy `bot/` implementation.

## Optional

- PostgreSQL 15+ for a live PostgreSQL provider test (`libpq` itself comes from
  the manifest)
- Redis 6.2+ when testing multi-worker crawler mode

## Clean Build

From a Developer PowerShell for Visual Studio:

```powershell
git clone https://github.com/microsoft/vcpkg C:\src\vcpkg
C:\src\vcpkg\bootstrap-vcpkg.bat
$env:VCPKG_ROOT = "C:\src\vcpkg"

vcpkg install --triplet x64-windows
cmake --preset release
cmake --build --preset release
ctest --preset release
```

The application and deployed Qt runtime are written to
`build/release/desktop/`. Launch `Gramsleuth.exe`; no console window is opened.

For debug and CI-equivalent commands, see the
[build operations guide](../operations/build.md).
