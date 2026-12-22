# Gramsleuth usage

This guide explains how to collect complete Instagram snapshots, test the
collector, initialize the Gramsleuth backend, import snapshots into SQLite, and
run or test the HTTP API and graph explorer frontend.

For the complete data contract and architecture, see [`README.md`](README.md).

## 1. Prerequisites

Install:

- Python 3.10 or newer
- Node.js 22.13 or newer
- npm
- Optional managed PostgreSQL database for external hosting

Confirm the commands are available:

```powershell
python --version
node --version
npm --version
```

On Windows, if `npm` resolves to a broken user-level installation, invoke the
installation bundled with Node directly:

```powershell
& 'C:\Program Files\nodejs\npm.cmd' --version
```

Use that full npm path in the remaining commands if necessary.

## 2. Collect a complete Instagram snapshot

Run the commands in this section from the repository root, not from
`backend/`.

### Create the Python environment

Create the environment once and install the declared dependencies:

```powershell
python -m venv venv
.\venv\Scripts\python.exe -m pip install -r bot\requirments.txt
```

If `venv/` already exists, do not run `python -m venv venv` over it. Confirm the
existing environment instead:

```powershell
.\venv\Scripts\python.exe --version
```

### Configure the authenticated web session

Create `.env` in the repository root:

```dotenv
INSTAGRAM_COOKIES='the entire Cookie value from an authenticated request'
USER_AGENT='the User-Agent value from the same browser request'
```

The variable name is `INSTAGRAM_COOKIES` with a trailing `S`. The scraper uses
the authenticated web transport and derives `X-CSRFToken` from the `csrftoken`
inside the cookie.

In Chrome, Edge, or Firefox:

1. Log in to Instagram in the browser profile that will supply the session.
2. Open Developer Tools and select **Network**.
3. Reload Instagram and select an Instagram `/api/v1/` request.
4. Open **Headers**, then copy the complete request `Cookie` and `User-Agent`
   values. Do not use the response's individual `Set-Cookie` headers.
5. For the signed-in account, its permanent ID is the digit-only value after
   `ds_user_id=` in the request cookie.

The cookie, especially `sessionid`, is a login credential. Never paste it into
chat, logs, issues, or documentation. Never commit `.env`. If it is exposed,
revoke the Instagram session before collecting data.

### Run the scraper

Pass the permanent digit-only Instagram ID:

```powershell
.\venv\Scripts\python.exe -m bot.scraper <instagram_user_id>
```

To select another output directory:

```powershell
.\venv\Scripts\python.exe -m bot.scraper <instagram_user_id> .\output
```

Without an override, completed snapshots are written to:

```text
bot/scraper/data/instagram-<user_id>-<snapshot_at>.json
```

The scraper fetches the subject, following, and followers; follows both lists to
their terminal pagination cursors; normalizes users to `{id, username, name}`;
and atomically writes one version 1 snapshot. It does not write an authoritative
snapshot if either direction fails or remains incomplete.

The scraper currently uses Instagram's authenticated private web endpoints. A
true mobile-session transport remains deferred. The Redis-backed recursive
crawler uses the same transport-neutral collector; see
[`crawler/README.md`](crawler/README.md) for its separate setup and operations.

### Test the scraper without making live requests

The scraper tests mock Instagram responses and do not use the cookie:

```powershell
.\venv\Scripts\python.exe -m unittest discover -s bot/tests -v
```

They cover permanent-ID preservation, user normalization, authenticated profile
response handling, terminal pagination, incomplete-list rejection, and final
snapshot output.

### Optional recursive crawler

After configuring Redis, the backend API, and a dedicated bot session, start
the ordered importer and one or more workers from the repository root:

```powershell
.\venv\Scripts\python.exe -m bot.crawler importer start
.\venv\Scripts\python.exe -m bot.crawler worker start
.\venv\Scripts\python.exe -m bot.crawler run create --seed <instagram_user_id> --depth 1
```

Do not run manual imports or database transfers while the crawler importer is
active. Full configuration, C2 commands, recovery, and safety rules are in
[`crawler/README.md`](crawler/README.md).

## 3. Open the backend directory

From the repository root:

```powershell
cd backend
```

Unless a section says otherwise, all remaining npm commands assume the current
directory is `backend/`.

## 4. Install backend dependencies

```powershell
npm install
```

This installs the TypeScript development dependencies from `package-lock.json`.
The generated `node_modules/` directory is ignored by Git.

## 5. Choose and initialize the database

### Local SQLite

SQLite is the default and needs no configuration:

```powershell
npm run db:init
```

This compiles the TypeScript backend, applies pending numbered migrations, and
creates or initializes:

```text
backend/data/gramsleuth.sqlite
```

That file is the default persistent SQLite database. It contains users,
relationship periods, import audit records, and the current snapshot watermark.
Do not commit it to GitHub.

Initialization is safe to rerun. Applied migration names and checksums are kept
in `schema_migrations`.

### Managed PostgreSQL

Copy `.env.example` to `.env` inside `backend/`, then edit it:

```dotenv
GRAMSLEUTH_DATABASE_PROVIDER=postgresql
DATABASE_URL=postgresql://user:password@host:5432/database?sslmode=require
GRAMSLEUTH_DB_POOL_MAX=10
```

Use the connection URL and TLS options provided by your database host. Never
commit `.env`.

Initialize the external database with the same command:

```powershell
npm run db:init
```

The output identifies the selected provider without exposing `DATABASE_URL`.

## 6. Understand or manually prepare a JSON snapshot

The scraper produces this structure automatically. To prepare a fixture by hand,
copy the example file and replace its data:

```text
backend/examples/snapshot.example.json
```

The required structure is:

```json
{
  "schemaVersion": 1,
  "importId": "stable-unique-import-id",
  "snapshotAt": 1784490600000,
  "subject": {
    "id": "12345678901234567890",
    "username": "example_user",
    "name": "Example User"
  },
  "following": {
    "complete": true,
    "users": []
  },
  "followers": {
    "complete": true,
    "users": []
  }
}
```

Important rules:

- Every Instagram ID must be a quoted, digit-only string.
- `username` and `name` must be present but may be `null`.
- Both `complete` values must be literal `true`.
- Set `complete: true` only after collection reaches the final page for that
  direction.
- A complete empty array closes every active relationship for that subject and
  direction.
- `importId` must remain stable when retrying the exact same file.
- Every new import must have a `snapshotAt` greater than the last imported
  snapshot.

Relationship direction:

```text
following.users: subject -> listed user
followers.users: listed user -> subject
```

## 7. Import the snapshot

From `backend/`, run:

```powershell
npm run db:import -- examples/snapshot.example.json
```

To import a file elsewhere:

```powershell
npm run db:import -- C:\path\to\snapshot.json
```

To import a scraper result while currently inside `backend/`:

```powershell
npm run db:import -- ..\bot\scraper\data\instagram-<user_id>-<snapshot_at>.json
```

A new import returns `"status": "imported"` with counts for users and
relationship changes. Retrying the identical snapshot returns
`"status": "replayed"` and does not modify the database.

The complete import runs inside one transaction. A validation or database error
rolls back all user, relationship, audit, and watermark changes.

## 8. Use another local SQLite file

Set `GRAMSLEUTH_DATABASE_PATH` before initialization or import:

```powershell
$env:GRAMSLEUTH_DATABASE_PATH = 'C:\path\to\another.sqlite'
npm run db:init
npm run db:import -- C:\path\to\snapshot.json
```

The environment variable applies to the current PowerShell session. Remove it
to return to the default database:

```powershell
Remove-Item Env:GRAMSLEUTH_DATABASE_PATH
```

## 9. Back up and verify SQLite

Create a new backup from `backend/`:

```powershell
New-Item -ItemType Directory -Force .\backups
npm run db:backup:sqlite -- .\backups\gramsleuth-2026-07-20.sqlite
```

The command uses SQLite's `VACUUM INTO` snapshot mechanism, writes through a
temporary file, checks database integrity and foreign keys, and publishes the
backup only after verification. It refuses to overwrite an existing path. Keep
backups outside the repository for real deployments; SQLite files may contain
sensitive relationship data.

Verify any SQLite database or backup without modifying it:

```powershell
npm run db:verify:sqlite -- .\backups\gramsleuth-2026-07-20.sqlite
```

The result includes integrity status and counts for users, follow periods, and
snapshot imports.

Restore is deliberately manual because it replaces the active source of truth:

1. Stop the API and all import processes.
2. Back up the current database to a new, separate path.
3. Verify the intended restore file with `db:verify:sqlite`.
4. Confirm no process has the configured database, `-wal`, or `-shm` file open.
5. Replace only the configured SQLite database file with the verified backup.
6. Run `db:verify:sqlite` against the restored file before restarting the API.

Do not restore by copying over a live SQLite database. PostgreSQL backups use
provider-managed tools and are not handled by this SQLite command.

## 10. Transfer SQLite data to managed PostgreSQL

This is necessary only when a populated local database should become the
starting state of a new external database. The PostgreSQL target must be empty.

1. Back up the SQLite file.
2. Stop all snapshot imports.
3. Configure `DATABASE_URL` in `backend/.env`.
4. Optionally configure the source path:

```dotenv
GRAMSLEUTH_SOURCE_SQLITE_PATH=C:\path\to\gramsleuth.sqlite
```

5. Run:

```powershell
npm run db:transfer:postgresql
```

The source is opened read-only. The command validates foreign keys, migrates the
target schema, refuses nonempty targets, transfers data transactionally, and
preserves relationship history and import ordering.

Afterward, compare important user lookups, current relationships, history, and
set-operation results between local and external databases before switching the
application to PostgreSQL.

## 11. Build and verify the backend

```powershell
npm run typecheck
npm run build
npm test
npm run db:count-users
npm run db:backup:sqlite -- C:\path\to\new-backup.sqlite
npm run db:verify:sqlite -- C:\path\to\backup.sqlite
npm run db:migrate
npm run db:transfer:postgresql
```

- `typecheck` checks TypeScript without producing files.
- `build` compiles `src/` into generated JavaScript under `dist/`.
- `test` compiles and runs the database configuration, migration, repository,
  validator, and importer tests. The suite includes agreeing and conflicting
  duplicate handling, replay, stale input, relationship lifecycle, rollback,
  and username transfer.
- `db:count-users` prints the selected provider and total unique users without
  modifying the database.
- `db:backup:sqlite` creates and verifies a new backup without overwriting an
  existing file.
- `db:verify:sqlite` checks integrity, foreign keys, and core table counts
  without modifying the selected file.
- `db:migrate` applies pending migrations without importing snapshot data.
- `db:transfer:postgresql` copies a local SQLite database into an empty managed
  PostgreSQL database.

Migration files are stored in `database/migrations/`. Never change a migration
after it has been applied; its recorded checksum will no longer match. Add the
next `NNN_name.sql` file and update `database/schema.sql` instead.

Both `dist/` and `node_modules/` can be regenerated and should not be committed.

## 12. Test a real snapshot in disposable SQLite

Use a separate database when validating collected data so the persistent
development watermark and relationships remain unchanged. From `backend/`:

```powershell
$testDb = Join-Path ([IO.Path]::GetTempPath()) ("gramsleuth-feature-" + [guid]::NewGuid().ToString("N") + ".sqlite")
$env:GRAMSLEUTH_DATABASE_PROVIDER = 'sqlite'
$env:GRAMSLEUTH_DATABASE_PATH = $testDb

npm run db:init
npm run db:import -- ..\bot\scraper\data\instagram-<user_id>-<snapshot_at>.json
npm run db:import -- ..\bot\scraper\data\instagram-<user_id>-<snapshot_at>.json

Write-Output $testDb
Remove-Item Env:GRAMSLEUTH_DATABASE_PROVIDER
Remove-Item Env:GRAMSLEUTH_DATABASE_PATH
```

The first import should return `"status": "imported"`. The second import of the
identical file should return `"status": "replayed"` with zero changes. The
printed SQLite path remains available for further inspection; delete that exact
temporary file only when it is no longer needed.

Collected snapshots under `bot/scraper/data/` are ignored by Git. Do not turn a
personal snapshot into a committed test fixture. When real data reveals an edge
case, reproduce it with small synthetic users and IDs in the backend tests.

## 13. Run and test the HTTP API

The API uses the same database provider as the database commands. Configure
optional server settings in `backend/.env`:

```dotenv
GRAMSLEUTH_HTTP_HOST=127.0.0.1
GRAMSLEUTH_HTTP_PORT=3000
GRAMSLEUTH_HTTP_MAX_BODY_BYTES=5242880
# GRAMSLEUTH_API_KEY=replace-with-a-long-random-secret
```

Start it from `backend/`:

```powershell
npm run api:start
```

The server applies migrations before listening and defaults to:

```text
http://127.0.0.1:3000
```

Check liveness and database readiness from another PowerShell window:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/health/live
Invoke-RestMethod http://127.0.0.1:3000/health/ready
```

When `GRAMSLEUTH_API_KEY` is configured, supply it to `/api/v1/*` routes:

```powershell
$headers = @{ Authorization = 'Bearer replace-with-your-key' }
Invoke-RestMethod http://127.0.0.1:3000/api/v1/users/12345678901234567890 -Headers $headers
```

Health routes are public. API routes include:

| Method | Route | Query/body |
|---|---|---|
| `GET` | `/api/v1/users/:id` | Permanent-ID lookup |
| `GET` | `/api/v1/users/by-username/:username` | Username lookup |
| `GET` | `/api/v1/users` | `namePrefix`, optional `limit`, `offset` |
| `GET` | `/api/v1/users/search` | `q`, optional `limit`, `offset`; searches username, ID, and name prefixes |
| `GET` | `/api/v1/users/:id/following` | Optional `at`, `limit`, `offset` |
| `GET` | `/api/v1/users/:id/followers` | Optional `at`, `limit`, `offset` |
| `GET` | `/api/v1/users/:id/changes` | Followers gained and lost between the latest two follower-capable snapshots for the user |
| `GET` | `/api/v1/relationships/history` | `followerId`, `followedId`, optional pagination |
| `GET` | `/api/v1/graph/all` | Complete current user and active-edge graph |
| `GET` | `/api/v1/import-state` | Current accepted-snapshot watermark for ordered producers |
| `POST` | `/api/v1/graph/combine` | JSON set-operation request |
| `POST` | `/api/v1/graph/view` | Same request plus directed evidence edges in the response |
| `POST` | `/api/v1/snapshots` | Complete version 1 snapshot JSON |

Example graph request:

```powershell
$body = @{
  subjectIds = @('10000000000000000001', '20000000000000000002')
  direction = 'outgoing'
  operation = 'intersection'
  limit = 50
  offset = 0
} | ConvertTo-Json

Invoke-RestMethod http://127.0.0.1:3000/api/v1/graph/combine `
  -Method Post `
  -ContentType 'application/json' `
  -Headers $headers `
  -Body $body
```

Import a snapshot through HTTP:

```powershell
$snapshot = Get-Content -Raw ..\bot\scraper\data\instagram-<user_id>-<snapshot_at>.json
Invoke-RestMethod http://127.0.0.1:3000/api/v1/snapshots `
  -Method Post `
  -ContentType 'application/json' `
  -Headers $headers `
  -Body $snapshot
```

Every response includes `X-Request-Id`; errors return a JSON object containing
`code`, `message`, and `requestId`. Server logs are one-line JSON records and do
not include request bodies or authorization values. Press `Ctrl+C` to trigger
graceful shutdown.

The default localhost binding is intentional. Before remote exposure, configure
a bearer key containing at least 16 characters and place the server behind an
HTTPS reverse proxy with appropriate rate limits. Startup rejects a non-loopback
host when no key is configured. Cross-origin browser access is not enabled yet;
configure it when the frontend origin is known.

## 14. Run the graph explorer frontend

Keep the backend API running. From a second PowerShell window at the repository
root:

```powershell
cd frontend
npm install
npm run dev
```

Open:

```text
http://127.0.0.1:5173
```

The Vite development server forwards `/api` and `/health` to the backend on
port 3000. For this initial local workflow, leave `GRAMSLEUTH_API_KEY` unset.

Basic workflow:

1. Wait for the empty Build screen to appear. The complete current network is
   cached for totals and **Show all**, but it is not drawn automatically.
2. Choose **Build** to clear the displayed graph, enter a username, Instagram ID,
   or name, and use Up/Down and Enter to choose the root. The root and all of its
   current followers and following connections are built one node at a time.
   Set **Depth of Recursion** under Interconnection Strength before Build to
   continue into those users' neighborhoods; the default is 1.
3. Click a node to select it and update the inspector. Shift+click toggles
   nodes and displays the union of their reciprocal groups. Ctrl+click
   toggles a node and displays only reciprocal groups containing every selected
   node. Opening Followers or Following
   loads the complete list automatically; there is no `Load more` cap. The
   header Followers and Following toggles expand or collapse each complete
   direction for every selected user; with no selection, they manage all
   displayed nodes. Following contains users each subject follows; Followers
   contains users who follow it. Mutual displays only users connected by edges
   in both directions and includes reciprocal links among those users so mutual
   triangles form. Collapsing a
   direction removes its edges and any nodes no longer kept by another layer.
   One-way relationships retain their single directed line outside Mutual. A
   explicitly selected user with a relationship toggle active is marked yellow
   as a Subject; all-node operations do not promote generated neighbors.
   Activating Mutual turns off Followers and Following for the same scope;
   newly revealed users remain normal nodes unless they own an active layer.
4. Press Space for general search. Searching for a user already on the canvas
   selects and centers it; choosing a user outside the current view starts a new
   root build. Up/Down and Enter work in both search modes, and successful
   user choices remain available under Recent searches when the palette reopens.
   Choosing one opens that user immediately rather than filling the input. The
   list clears when the page is refreshed. Set-equation examples are clickable
   presets in both Space search and the landing-page root chooser; either palette
   can execute the loaded equation.
5. Choose **Show all** to progressively render every current user and active
   connection. The lower-left node count includes the percentage of the total
   network that has been built so far.
6. Left-drag to pan the view, and scroll or use `+`/`-` to zoom. Double-click
   does not zoom. Press Backspace to fit all displayed nodes. Hold the middle
   mouse button over a node and drag to move that node; if layout was running,
   it resumes from the new position after release. Press Escape outside the
   search dialog to clear the current selection. Press Ctrl+A to select every
   displayed Subject.
7. Deselect the current user, open Layout in the inspector, and adjust dispersion
   from 0–300, attraction from 0–200, node size, line thickness, or Username Tolerance.
   Dispersion separates users that have no displayed connection; Attraction pulls
   connected users together and defaults to 100. Lower username tolerance values
   retain labels farther out; zero disables the size threshold. Line thickness
   remains active at every zoom level and uses antialiased edge rendering.
8. Use **Clear** to remove all displayed nodes without deleting stored data.
   Use **Clean** to temporarily show selected nodes and every reciprocal group
   containing them. Clean can be applied again to that subset; selecting a new
   reciprocal group while active narrows the cleaned graph. Empty-canvas clicks
   preserve the selection and Clean state. Fit follows the cleaned bounds. Use
   **Save image** for the current graph camera view.
9. The footer shows the `Ctrl+Z`/`Cmd+Z` hint. Press the shortcut
   outside text fields to undo the most recent graph search, selection/group
   change, Clean step, expansion, relationship layer, interconnection option,
   or middle-button node movement. Node movement restores the complete pre-drag
   position snapshot and stops the active physics pass.
   Snapshot imports are database mutations and are
   not undone.

The command-palette search input is left-aligned. Press Tab outside editable
controls to hide or show the inspector and return its width to the graph; the
panel has no close button. Build and Import snapshot are grouped after the
Gramsleuth title. Show all sits immediately left of the wider centered search;
Pause, Re-run, and Reset sit immediately right. The relationship-layer scope and Followers,
Following, and Mutual buttons sit left of Clear; Clear, Clean, and Save image
remain on the right side of the header. Visible graph usernames always have a white background for contrast.
The SQL export implementation remains available without a header button.
The graph canvas no longer uses a
grid-pattern background.

Interconnections are enabled by default. Deselect the current user and choose a
mode from the inspector:

- **Regular view** for expanded relationship edges plus interconnections.
- **Only interconnections** to display only fully reciprocal groups meeting the
  current Interconnection Strength.
- **No interconnections** to show only regular expanded or query-evidence edges.

With no selected user, the inspector provides Layout, Regular View, No
Interconnections, and Only Interconnections controls. Interconnection Strength
defaults to 3; raise it to 4, 5, or higher to isolate larger groups where every
pair follows one another. Each maximal Connected Selection receives a different
color. Clicking a user highlights every qualifying selection containing that
user and removes color from other reciprocal groups. Shift+click unions
the reciprocal groups belonging to selected users; Ctrl+click intersects
them. Intersection colors the complete shared group, so blue edges between
other members are intentional context; reciprocal edges outside the shared
groups remain neutral. Overlapping groups may share users. Changing modes keeps the loaded
graph data but re-runs dispersion against that mode's visible relationships.
Settled positions are cached per mode, so returning to a previously arranged
mode is immediate. Active Subjects remain yellow.

For views through 180 visible nodes, connected pairs are excluded from direct
repulsion and receive only the adjustable attraction force. Larger views use the
worker layout and translate Attraction into edge weight so connections retain a
net pull without blocking the interface. The worker uses recursive Barnes–Hut
spatial groups rather than comparing every node pair. During progressive builds,
the percentage beside the layout status shows how much of the requested view is
currently rendered. Small layouts reuse cached packed physics buffers; large
layouts compute several iterations before publishing a packed result, briefly
yield between batches, and automatically reduce renderer position-copy frequency
as size grows or motion settles, with a final position copy when layout completes.
Barnes-Hut accuracy becomes more approximate as the graph grows. When both
directions are visible, a reciprocal relationship appears as one mutual line
and uses one weighted physics spring. Filtering down to Followers or Following
restores the remaining one-way arrow. Once a build enters the large-layout tier, subsequent topology batches
retain the same layout controller and refresh its compact worker matrices.

Regular View can optionally color every reciprocal group. For a selected user,
open **Reciprocal Groups** to toggle each containing group's edges between its
assigned color and plain rendering. Each group can be named; the session name is
keyed to its canonical member set and therefore appears for every group member.
The main group row remains a quick color toggle. Use the dropdown beside it to
toggle coloring or Hamiltonian-cycle Outline mode, choose a custom color, rename
the group, search its members by username/name/Instagram ID, or select a member.
Outline mode draws only the group's cycle instead of every clique connection;
the hidden chords remain available to layout physics and analysis.
Followers and Following disclosures also
provide **Export .txt** beside **Add all users to graph**; exports include every
loaded username, name, and Instagram ID with no display cap. Sigma considers
every eligible username label instead of dropping arbitrary nodes for label
density, while Username Tolerance still hides labels as the view zooms out.

The centered footer relationship key uses matching colored dots for Subject,
Result, and Connected Selection and labels edge direction as `→ Follows`. The
footer tips also identify middle-drag node movement, Shift+click union, Ctrl+click intersection, Ctrl+A Subject selection,
and Tab panel toggle alongside the other keyboard controls.

The inspector presents Username, Name, and Instagram ID together in one identity
box. First Seen, Last Seen, and Profile Updated remain visible at the bottom of
the panel without a separate disclosure control. Open Changes to review every
user who followed or unfollowed the selected account between its latest two
follower-capable snapshots. A second such snapshot is required for comparison.
Following, Followers, and Changes include panel searches for username, name, or
Instagram ID; these only filter the loaded display and do not cap or alter the
complete lists used by graph and export actions.

Set-operation views contain only result nodes and users participating in their
evidence edges. All graph views use an unbounded coordinate plane, so larger
networks occupy more pannable space instead of being compressed into the same
fixed footprint. Views reveal one node at a time, beginning with the selected
or root user, or the alphabetically first user when neither exists, and follow
connections before starting unrelated components.

The Space palette also accepts one-direction, one-operator set equations:

```text
following(@alice) & following(@bob)
followers(@alice) | followers(@bob)
following(@alice) - following(@bob)
```

The SQL file is a display-subset export with namespaced export tables. It is not
a full database backup and does not contain complete relationship-period
history. Use the guarded SQLite backup command for database recovery.

## Troubleshooting

### Virtual environment cannot copy `venvlauncher.exe`

This usually means `venv/` already exists or its Python executable is in use.
Do not recreate an intact environment over itself. Check it with:

```powershell
.\venv\Scripts\python.exe --version
.\venv\Scripts\python.exe -c "import requests, dotenv; print('dependencies: OK')"
```

### Scraper returns HTTP 401

Confirm the repository-root `.env` exists and uses the exact plural variable
name:

```dotenv
INSTAGRAM_COOKIES='the complete fresh request Cookie value'
USER_AGENT='the User-Agent from the same request'
```

Use the request's combined `Cookie` header, not only `csrftoken` and not the
response's `Set-Cookie` headers. The cookie must contain `sessionid`,
`ds_user_id`, and `csrftoken`. A logout, password change, security challenge, or
expired session requires a fresh cookie.

The root `.env` configures the scraper. `backend/.env` independently selects
SQLite or PostgreSQL for backend commands.

### Scraper rejects a user ID or profile response

Pass the permanent digit-only ID, not a username. For the currently signed-in
account, use the value after `ds_user_id=` in its request cookie. If a previously
working request begins returning an empty or malformed profile, refresh the
browser session and cookie before retrying; Instagram's private response fields
are not a stable public contract.

### `npm` cannot find `npm-cli.js`

The Windows user-level npm launcher may be broken. Use:

```powershell
& 'C:\Program Files\nodejs\npm.cmd' install
& 'C:\Program Files\nodejs\npm.cmd' run db:init
```

### `node:sqlite` experimental warning

Node 22 labels its built-in SQLite API as experimental. The warning alone does
not indicate a failed command. Use the process exit code and printed result to
determine success.

### API returns HTTP 401

If `GRAMSLEUTH_API_KEY` is set in `backend/.env`, include the exact value as a
bearer token. Health routes do not require it:

```powershell
$headers = @{ Authorization = 'Bearer replace-with-your-key' }
```

### API refuses a snapshot body

The default request-body limit is 5 MiB. Increase
`GRAMSLEUTH_HTTP_MAX_BODY_BYTES` only after considering available memory and
proxy limits. Invalid or incomplete snapshots are rejected before the database
transaction begins.

### Snapshot is older than the watermark

New snapshots must be imported in strictly increasing `snapshotAt` order. Do
not change the timestamp merely to bypass this protection; verify that the
correct files are being processed in chronological order.

### Incomplete list is rejected

The authoritative importer accepts only complete lists because absent IDs close
relationships. Finish all source pagination before marking the list complete.

### Database file should be reset

Do not delete a database that contains needed imports. Back it up first. For a
disposable empty development database, remove the SQLite file and run
`npm run db:init` to create a new one.

### PostgreSQL connection fails

Confirm `GRAMSLEUTH_DATABASE_PROVIDER=postgresql`, check `DATABASE_URL`, and use
the host's required TLS settings. The application does not weaken certificate
verification automatically.

### PostgreSQL transfer says the target is not empty

The transfer intentionally refuses to merge or overwrite data. Select a new
empty database or perform a separately reviewed reconciliation; do not bypass
the protection.

## Convex mirror

The standalone scraper writes JSON first. The crawler importer submits to the
existing backend first and retries failed mirror uploads with the same import ID.
Only the importer container needs the two settings below. Recreate it after
changing settings. Leave both unset to disable mirroring.

Set these in the repository root .env (or the environment).

- GRAMSLEUTH_CONVEX_SITE_URL is the HTTPS HTTP action origin ending in .convex.site.
- GRAMSLEUTH_CONVEX_TOKEN is a random secret shared with the Convex deployment.
  Set it with npx convex env set GRAMSLEUTH_CONVEX_TOKEN in bot/convex-db.
  Keep the deployment key separate from runtime settings.

Run npm ci and npm test in bot/convex-db. Use npx convex dev --once for a
configured development project. Check the deployment target before publishing.

Each snapshot contains historical profiles and directed follows (source follows
target). Use snapshots.by_subject with complete=true, or the internal
snapshots:latest query. Filter profiles and follows by that snapshot ID.
Interrupted uploads can leave incomplete rows. Replaying the identical snapshot
resumes the upload. A changed payload with the same importId is rejected.

To replay a saved standalone snapshot from the repository root, run

    python -c "import json,sys; from bot.scraper.convex_upload import push_snapshot; push_snapshot(json.load(open(sys.argv[1],encoding='utf8')))" path/to/snapshot.json
