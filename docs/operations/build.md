# Build — CMake Presets

> Stub — filled in GSK-M01.

* Presets: `release`, `debug`, `ci`
* `vcpkg.json` pins Qt 6.6, sqlite3, libpq, nlohmann/json, gtest
* CI: Windows GitHub Actions `cmake --preset ci && ctest`
* Lint: `qss-lint` rejects `gradient|radius>2`, `markdownlint docs/**`, `lychee`
