# Gramsleuth backend

The root [`README.md`](../README.md) is the canonical project guide and JSON
contract. Keep it synchronized with backend behavior.

## Setup

```powershell
npm install
npm run db:init
```

`db:init` applies the numbered migrations in `database/migrations/`. To apply
pending migrations without the rest of the initialization output, run
`npm run db:migrate`.

The default database is `data/gramsleuth.sqlite`. Set
`GRAMSLEUTH_DATABASE_PATH` to use a different file.

For managed PostgreSQL, copy `.env.example` to `.env`, set
`GRAMSLEUTH_DATABASE_PROVIDER=postgresql` and `DATABASE_URL`, then use the same
commands. See the root README and `usage.md` for transfer instructions.

## Import a JSON snapshot

Start from [`examples/snapshot.example.json`](examples/snapshot.example.json).
Each import contains one subject and complete lists for both directions:

- `following.users`: the subject follows each listed user.
- `followers.users`: each listed user follows the subject.

Instagram IDs must be quoted, digit-only strings. Both `complete` fields must be
literal `true`; the importer rejects partial lists because missing IDs would
otherwise be interpreted as ended relationships.

```powershell
npm run db:import -- examples/snapshot.example.json
```

The command validates and normalizes the complete document before opening its
transaction. It then checks replay and timestamp rules, reconciles usernames,
upserts users, applies both relationship directions, closes missing edges,
records the audit row, and advances the global watermark. Any failure rolls the
transaction back.

An exact replay returns `"status": "replayed"` without changing the database.
A different payload using the same `importId`, or a new snapshot whose
`snapshotAt` is not newer than the watermark, is rejected.

## Verify

```powershell
npm run typecheck
npm test
```
