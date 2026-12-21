# Installation — Prerequisites

For the Rust client, use the [portable package](portable.md) or [developer quickstart](rust-desktop.md).

This is the authoritative prerequisite list for building the Qt desktop client
on Windows. The existing web and crawler services have separate runtime needs.

## Required

- Windows 10 or 11, 64-bit
- Visual Studio 2022 or Build Tools 2022 17.6+, with **Desktop development with
  C++** and the Windows SDK
- CMake 3.27 or newer
- Ninja 1.11 or newer
- Git and a vcpkg checkout
- Qt 6.6 or newer with the MSVC 2022 64-bit kit, or the manifest's optional
  `source-qt` feature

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
$env:CMAKE_PREFIX_PATH = "C:\Qt\6.8.3\msvc2022_64"

vcpkg install --triplet x64-windows
cmake --preset release
cmake --build --preset release
ctest --preset release
```

Adjust `CMAKE_PREFIX_PATH` to the installed Qt version. To build the pinned Qt
6.6.3 dependency through vcpkg instead of installing the Qt SDK, omit that
variable and replace the install command with:

```powershell
vcpkg install --triplet x64-windows --x-feature=source-qt
```

The application and deployed Qt runtime are written to
`build/release/desktop/`. Launch `Gramsleuth.exe`; no console window is opened.

For debug and CI-equivalent commands, see the
[build operations guide](../operations/build.md).
