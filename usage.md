# Gramsleuth usage

This guide explains how to install and run the currently implemented
Gramsleuth backend. The HTTP API and frontend have not been built yet, so there
is no long-running application server to start. The current workflow initializes
SQLite, validates JSON snapshots, and imports them transactionally.

For the complete data contract and architecture, see [`README.md`](README.md).

## 1. Prerequisites

Install:

- Node.js 22.13 or newer
- npm
- Optional managed PostgreSQL database for external hosting

Confirm both commands are available:

```powershell
node --version
npm --version
```

On Windows, if `npm` resolves to a broken user-level installation, invoke the
installation bundled with Node directly:

```powershell
& 'C:\Program Files\nodejs\npm.cmd' --version
```

Use that full npm path in the remaining commands if necessary.

## 2. Open the backend directory

From the repository root:

```powershell
cd backend
```

All commands below assume the current directory is `backend/`.

## 3. Install dependencies

```powershell
npm install
```

This installs the TypeScript development dependencies from `package-lock.json`.
The generated `node_modules/` directory is ignored by Git.

## 4. Choose and initialize the database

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

## 5. Prepare a JSON snapshot

Copy the example file and replace its data:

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

## 6. Import the snapshot

From `backend/`, run:

```powershell
npm run db:import -- examples/snapshot.example.json
```

To import a file elsewhere:

```powershell
npm run db:import -- C:\path\to\snapshot.json
```

A new import returns `"status": "imported"` with counts for users and
relationship changes. Retrying the identical snapshot returns
`"status": "replayed"` and does not modify the database.

The complete import runs inside one transaction. A validation or database error
rolls back all user, relationship, audit, and watermark changes.

## 7. Use another local SQLite file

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

## 8. Transfer SQLite data to managed PostgreSQL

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

## 9. Build and verify

```powershell
npm run typecheck
npm run build
npm test
npm run db:migrate
npm run db:transfer:postgresql
```

- `typecheck` checks TypeScript without producing files.
- `build` compiles `src/` into generated JavaScript under `dist/`.
- `test` compiles and runs the validator and importer test suite.
- `db:migrate` applies pending migrations without importing snapshot data.
- `db:transfer:postgresql` copies a local SQLite database into an empty managed
  PostgreSQL database.

Migration files are stored in `database/migrations/`. Never change a migration
after it has been applied; its recorded checksum will no longer match. Add the
next `NNN_name.sql` file and update `database/schema.sql` instead.

Both `dist/` and `node_modules/` can be regenerated and should not be committed.

## 10. Start the application

There is currently no API server or frontend process. At this stage, “starting”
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
