# Portable Search Kit

## Install

Use the package for your own OS and architecture. Extract the entire folder to a trusted location you control. Keep resources beside search-kit.exe on Windows or search-kit on Linux. Preserve the executable bits on both search-kit and resources/node when archiving Linux builds. The desktop needs a graphical session with OpenGL and the usual system runtime libraries. Windows uses the x64 Visual C++ runtime. Linux builds target Ubuntu 24.04 x64 with X11 or Wayland.

Open the executable, then Settings. Select a writable absolute SQLite path outside the installation directory. A local session launches the included Node service on loopback. No system Node, Python, Redis or internet access is needed for file import. Use Datasets to preview a complete v1 JSON file, verify your destination and confirm. For remote storage choose a PostgreSQL-backed HTTPS service and enter its API key. See [connection and use](rust-desktop.md).

## Optional collector

Only the built-in scraper needs Python. From the extracted folder create a dedicated environment outside the package. These commands use Python 3.13 and need internet access to install dependencies.

Windows PowerShell

~~~powershell
py -3.13 -m venv "$HOME\sk-collector"
& "$HOME\sk-collector\Scripts\python.exe" -m pip install -r resources/bot/requirements.txt
~~~

Linux

~~~sh
python3.13 -m venv "$HOME/sk-collector"
"$HOME/sk-collector/bin/python" -m pip install -r resources/bot/requirements.txt
~~~

In Scraper choose Built-in Python, enter the absolute interpreter path from the second command and test the connection. Never place cookies or service keys in the package. External APIs use separate credentials and work without Python.

## Build and check a package

Use the [Rust toolchain](rust-desktop.md), the official standalone Node.js 22.x distribution at least 22.13 and npm. A distro-specific Node binary may require shared libraries on the target. Build on the target OS from a clean checkout. The destination must be new. Set NODE_LICENSE to the matching Node distribution LICENSE file before distributing and review all third-party notices. Without that file the build is for local testing only.

~~~sh
npm ci --prefix backend
node search-kit/packaging/build.mjs portable
node search-kit/packaging/smoke.mjs portable
~~~

Run the smoke command again with the absolute Python interpreter path as its final argument to exercise the optional installed bridge. Build with the script even if you already ran cargo build. It enables bundled resource resolution, compiles the service, and copies production dependencies and migrations. Never distribute the development binary.

The test relocates the package to a fresh folder, clears the client PATH, uploads an example file through the queue into temporary SQLite and looks up the subject. A separate executable-only copy probes readiness and import state against a loopback mock with a synthetic key. This checks authenticated API behavior independently of deployed TLS. The optional bridge test rejects an empty request without contacting an account. These headless checks do not exercise graphics or saved credentials.

## Troubleshooting and rollback

- If local startup fails, re-extract the complete package. Check executable permissions and database directory access. The packaged app never falls back to system Node.
- If the collector is unavailable, check that the selected interpreter can run with -I and import requests. Recreate its environment if moved.
- If remote authentication fails, check the HTTPS origin and key. Leave Remember unchecked if the OS credential store is locked.
- Before upgrading, disconnect and follow the [database copy and restore procedure](../operations/desktop-database-compatibility.md). Keep the previous install and backup. To roll back, exit Search Kit, restore the pre-upgrade database copy to a separate path and launch the prior client against it. Preserve the newer database for reconciliation. For the previous Qt build follow the [separate worktree instructions](../operations/build.md#qt-rollback).
