# Rust desktop quickstart

Before using a Qt database, follow the [copy and restore procedure](../operations/desktop-database-compatibility.md).

The [Rust workspace](../../search-kit/Cargo.toml) builds independently of Qt and the rendering spike. Use Rust 1.100.1 with a native linker and a graphics driver supporting OpenGL. Windows x64 uses MSVC with the Windows SDK. Linux x64 requires X11 or Wayland for interactive use.

From the repository root run the following commands.

~~~sh
cd search-kit
cargo test --locked
cargo run --locked
~~~

The application starts on Display with a Disconnected indicator. It does not open a database, contact a server or launch Python or Redis. The initial shell provides navigation and service status. Configure a connection in Settings. After connecting, open Display to search, Scraper to collect, or Datasets to upload.

| Action | Shortcut |
| --- | --- |
| Display | Ctrl+1 |
| Scraper | Ctrl+2 |
| Settings | Ctrl+3 |
| Datasets | Ctrl+4 |
| Quit | Ctrl+Q |

The rail shows the active page. Click a page or use the shortcuts. From either disconnected work view, View connection settings opens Settings. The service indicator stays visible when switching pages.

The shell renders a snapshot of provider and request metadata on each frame. The service owns I/O. Implementations must return cached, redacted values without blocking the frame loop. See [ADR-005](../decisions/ADR-005-rust-desktop.md) for worker lifetime and rollback.

## Connect SQLite locally

Use Node 22.13 or later on PATH. From the repository root, prepare the development backend once and rebuild after TypeScript changes.

~~~sh
cd backend
npm ci
npm run build
cd ../search-kit
cargo run --locked
~~~

Open Settings with Ctrl+3. Enter an absolute path in a writable directory, for example a new search-kit.sqlite in your local data folder. Choose Connect SQLite. Parent directories and the database are created if missing. Connecting runs backend migrations. Use a copy of existing data and avoid legacy Qt files until compatibility is verified.

The shell shows SQLite and the authenticated request ID when ready. Disconnect stops the owned Node process. Reconnect after a crash using the same file. The development build uses the backend beside the source workspace. The [portable package](portable.md) resolves Node and the service beside the executable. No network service, Python, Redis or .env file is required for local use.

## Connect an existing PostgreSQL service

Configure the TypeScript backend with GRAMSLEUTH_DATABASE_PROVIDER=postgresql, DATABASE_URL and a strong GRAMSLEUTH_API_KEY of at least 16 characters. Keep the database URL on the server. Serve the API through HTTPS with a trusted certificate. Preserve the Authorization and X-Request-Id headers. Anonymous requests to /api/v1/import-state must return 401.

In Settings, disconnect any active session and choose External PostgreSQL. Enter the HTTPS origin such as https://api.example.org and the API key. Choose Connect PostgreSQL. Search Kit verifies the anonymous challenge, provider readiness and authenticated import state before displaying the active destination. Redirects, invalid TLS, an unexpected provider or invalid credentials leave the app disconnected.

Saving is optional. Search Kit uses Windows Credential Manager or Linux Secret Service under Gramsleuth.SearchKit, keyed by canonical origin including nondefault ports. Gramsleuth/profiles.json beneath the local configuration directory contains only saved origins. Restart disconnected, select a saved origin and leave the key blank to use its stored credential. To replace it, enter a new key and enable saving. To remove it, delete its entry in the OS store and remove its origin from the JSON list while the app is closed. If the store is unavailable, clear the save checkbox and supply the key for one session. No plaintext fallback exists.

## Preview and import datasets

1. Connect in Settings. Open Datasets with Ctrl+4 and verify the SQLite file path or PostgreSQL service origin.
2. Choose files or drop one or more v1 JSON files onto Datasets. Try [the example snapshot](../../backend/examples/snapshot.example.json) in a disposable database. Linux file selection uses an XDG desktop portal.
3. Check the subject ID, following and follower counts, import ID and status for each file. Preview reads files locally. Missing, empty, malformed, incomplete, duplicate-path and oversized files are skipped. Each file may contain up to 5 MiB. The preview retains all ready snapshots in memory, so split large collections into smaller batches.
4. Click **Import ready files** to send the captured snapshots. Selecting a new batch replaces the preview. Choose **Clear list** to discard it. Disconnecting also clears the list. Reselect files to pick up changes made since preview.
5. Watch per-file results. The queue submits in timestamp order and reports results in selection order. Ready means the basic format passed. Server checks can still reject invalid IDs, stale timestamps or conflicting imports. Successfully imported files remain committed if another file fails.

Switching pages leaves the queue running. Settings allows cancellation of remaining imports or retry of an unconfirmed write. See the [queue contract](../architecture/import-pipeline.md#rust-session-queue).

## Collect and import snapshots

1. Connect a storage profile in Settings. Open Scraper with Ctrl+2 and verify the displayed destination.
2. Select **Built-in Python** and enter an absolute path to a trusted Python executable with requests installed, then enter the cookie header. Alternatively choose **External API**, enter the HTTPS provider base URL and its separate bearer token. See the [provider guide](../api/scraper-provider.md). Changing the provider or endpoint clears the entered secret.
3. Choose **Test connection**. The Python check imports requests in isolated mode without contacting Instagram. External discovery checks capabilities. Provider credentials last for the connection and never double as database credentials.
4. Enter a permanent numeric subject ID, then choose **Collect and import**. Follow the displayed job ID and progress. Complete snapshots enter the shared import queue automatically, waiting for any earlier batch to settle.
5. **Cancel collection** prevents delivery even if the provider finishes concurrently. After delivery, use Settings to manage the queue. Cancellation cannot undo a committed write.

If contact is interrupted, use **Retry status** or **Retry cancellation** for the original job. **Retry import** reuses the captured snapshot. Resolve an unconfirmed write before disconnecting. Closing the app loses in-memory job state. Record the job ID before leaving if the outcome is uncertain.

Disconnecting storage while collecting requests cancellation and discards late results. Reconnecting creates a new queue even for the same database. A remote job may still finish if cancellation cannot be confirmed.

## Search and inspect users

Connect a destination in Settings and open Display with Ctrl+1. Press Space to focus search, then type a permanent numeric ID, @username or name prefix. The service ranks matches and returns 12 per page. If several names match, compare the permanent IDs below each result. Use Up and Down while editing, then Enter to inspect. You can also click a match.

Select Followers for incoming relationships or Following for outgoing relationships. Use Previous and Next to browse 25 users at a time. Select a related user to inspect them. Choose Search to refresh after importing new data. Clear removes the query and inspector. Disconnecting clears both lists and cancels outstanding reads.

### Explore relationships

Select a result to place it on the graph. Open Followers or Following to add the visible page. Each arrow runs from the follower to the account they follow. Reciprocal follows appear as two parallel arrows. Browse more pages or select another node to expand from it. Only relationships you have opened are shown. An absent edge does not establish that a relationship is missing.

The gold node is the account in the inspector. Hover for its name and permanent ID. Click a node to inspect it. Drag the canvas to pan, scroll over a point to zoom there, or use the zoom buttons. Fit frames the explored users. Adding new users automatically fits the graph while keeping previously placed users fixed relative to one another.

Searching again retains the explored graph. After an import, use Clear and rebuild the view to discard earlier edges. Disconnecting also clears the graph.

### Inspect time and changes

In Display, select a user, enter a Unix timestamp in milliseconds, choose Apply time and then open Followers or Following. The active time above the graph applies to every page and further expansion. A follow is visible from its start up to, but excluding, its end. Search and names reflect the current user directory. Choose Explore to reset the graph to current relationships.

Latest follower changes shows gains and losses between the selected account's two most recent snapshots, independently of the graph time. Click a name to inspect it. These lists do not add historical edges to the graph.

### Compare two accounts

Choose Pin for comparison for the first account. Search for a second account, inspect it and pin it too. The permanent IDs appear in pin order. Click a pin to remove it. Choose Followers to compare incoming lists or Following to compare outgoing lists.

- Union includes users in either list.
- Intersection includes users in both lists.
- First minus second includes users only in the first list. Reverse the pins to reverse the subtraction.

Comparisons use current relationships. Each page replaces the graph with the two pinned accounts, up to 25 matches and the actual directed edges returned by the service. Two isolated pins can mean no matches. Check the result list for errors. Select a node or row to inspect it, then choose Explore to expand it or resume searching. Clear in Explore mode also removes pins.

## Export the displayed graph

Wait for the query and layout to finish. The graph toolbar enables both exports once it contains users.

- Choose **Save PNG** to capture only the rendered canvas at its current pan, zoom and display scale. Fit first for an overview. The crop includes highlighted nodes and any overlay inside the canvas. If the window changes size during capture, retry.
- Choose **Save SQL** to save every loaded graph node and directed edge, including off-camera nodes. Exploration accumulates expanded pages within the current time scope. A comparison includes its pins and the active page. Unloaded pages, raw metadata, change lists and relationship history are excluded.

Choose a destination in the save dialog. Cancel leaves files untouched. A successful save replaces the selected file. Treat both formats as sensitive data.

The UTF-8 SQL script uses the web client's SQLite export schema v1. Open a fresh database with SQLite and run the script using the shell's .read command. Inspect gramsleuth_export_metadata, gramsleuth_export_users and gramsleuth_export_edges. Reusing a database can retain rows from earlier exports. Use the database backup tools for a complete restore.
