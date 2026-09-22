# Build — CMake Presets

[![Desktop](https://github.com/MessyToilet/Gramsleuth-Search-Kit/actions/workflows/desktop.yml/badge.svg)](https://github.com/MessyToilet/Gramsleuth-Search-Kit/actions/workflows/desktop.yml)

The native client is a C++20 Qt 6 Widgets application. The checked-in presets
are the supported build interface; avoid configuring an ad hoc build directory
when reproducing a CI failure.

## Prerequisites

Install the tools listed in
[Installation](../getting-started/installation.md), install a Qt 6.6+ MSVC SDK,
clone vcpkg, and expose both locations for the current shell:

```powershell
$env:VCPKG_ROOT = "C:\src\vcpkg"
$env:CMAKE_PREFIX_PATH = "C:\Qt\6.8.3\msvc2022_64"
```

The default manifest resolves SQLite, libpq, nlohmann/json, and GTest from its
pinned baseline. Developers who do not have a Qt SDK can ask vcpkg to build the
pinned Qt 6.6.3 dependency by installing the optional `source-qt` feature:

```powershell
vcpkg install --triplet x64-windows --x-feature=source-qt
```

## Presets

| Preset | Configuration | Tests | Intended use |
| --- | --- | --- | --- |
| `debug` | Debug | Available | Local development and debugging |
| `release` | Release | Available | Optimized local package |
| `ci` | Release | Enabled | Reproduce the GitHub Actions build |

Configure, compile, and test with matching preset names:

```powershell
cmake --preset debug
cmake --build --preset debug
ctest --preset debug
```

Run focused suites with CTest's name filter:

```powershell
ctest --preset debug -R parity
ctest --preset debug -R "app_navigation|core_types|qss_policy"
```

On Windows, the `Gramsleuth` post-build step runs `windeployqt` next to the
executable. Release output is under `build/release/desktop/`.

## CI and Policy Checks

The Desktop workflow builds with both `windows-2022` and `windows-2025`. It
restores a cached Qt 6.8.3 SDK, installs the default vcpkg manifest, configures
the `ci` preset, builds, and runs CTest. The QSS policy rejects gradients,
shadows, and corner radii above 2 px. The known-bad fixture is expected to fail
validation, proving the policy itself is active.

Documentation changes should also pass the repository's Markdown and link
checks described in [Contributing](../CONTRIBUTING.md).
