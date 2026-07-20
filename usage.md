# Gramsleuth usage

This guide explains how to collect complete Instagram snapshots, test the
collector, initialize the Gramsleuth backend, and import snapshots into SQLite.
The HTTP API and frontend have not been built yet, so there is no long-running
application server to start.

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
.\venv\Scripts\python.exe -m pip install -r requirments.txt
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
true mobile-session transport and the Redis-backed crawler remain deferred.

### Test the scraper without making live requests

The scraper tests mock Instagram responses and do not use the cookie:

```powershell
.\venv\Scripts\python.exe -m unittest discover -s bot/tests -v
```

They cover permanent-ID preservation, user normalization, authenticated profile
response handling, terminal pagination, incomplete-list rejection, and final
snapshot output.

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

## 9. Transfer SQLite data to managed PostgreSQL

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

## 10. Build and verify the backend

```powershell
npm run typecheck
npm run build
npm test
npm run db:count-users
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
- `db:migrate` applies pending migrations without importing snapshot data.
- `db:transfer:postgresql` copies a local SQLite database into an empty managed
  PostgreSQL database.

Migration files are stored in `database/migrations/`. Never change a migration
after it has been applied; its recorded checksum will no longer match. Add the
next `NNN_name.sql` file and update `database/schema.sql` instead.

Both `dist/` and `node_modules/` can be regenerated and should not be committed.

## 11. Test a real snapshot in disposable SQLite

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

## 12. Start the application

There is currently no API server or frontend process. At this stage, "starting"
Gramsleuth means preparing the backend for imports:

```powershell
cd backend
npm install
npm run db:init
```

Then import snapshots as they become available:

```powershell
npm run db:import -- path\to\snapshot.json
```

All database commands use the provider selected in `.env`. With no `.env`, they
use local SQLite. With `GRAMSLEUTH_DATABASE_PROVIDER=postgresql`, they use the
managed database configured by `DATABASE_URL`.

This section will be updated with server and frontend start commands when those
components are implemented.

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
