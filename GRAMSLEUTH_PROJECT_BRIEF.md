# Gramsleuth Search Kit: Final Backend Schema and Concepts

## Project goal

Build a TypeScript application that imports complete Instagram follower and
following snapshots, stores users and directed follow relationships in SQLite,
supports current and historical relationship queries, and performs graph set
operations such as union, intersection, and difference.

Create this project structure at the repository root:

```text
backend/
  database/
    schema.sql
  src/
frontend/
```

SQLite is the default local database. Managed PostgreSQL is the external-hosting
option. Both providers sit behind the same asynchronous data-service contract so
future API handlers do not depend on a database driver.

## Core decisions

- The application only handles Instagram data.
- Instagram IDs contain digits, but must be represented as `string` in
  TypeScript and stored as digit-only `TEXT` in SQLite. This avoids precision
  loss from JavaScript's `number` type.
- A follow is directed: `A -> B` means A follows B.
- One edge is outgoing from A and incoming to B. These are two views of the
  same stored relationship, not two different relationships.
- Every imported followers/following list is a complete snapshot for its
  subject user and direction. A list may be treated as complete only when the
  producer explicitly confirms that it reached the source's terminal page.
- New snapshots must be imported in strictly increasing `snapshotAt` order.
  Exact replays are idempotent; a new snapshot at or before the latest accepted
  timestamp is rejected. This keeps relationship periods correct when files
  arrive late or are processed twice.
- Relationship history must be retained.
- Usernames and display names are mutable. The permanent Instagram ID is the
  user's identity.
- Usernames are case-insensitively unique in the current user state.
- The selected provider is the persistent source of truth: local SQLite by
  default or managed PostgreSQL for external hosting. Never write to both
  providers for the same deployment. Version 1 caches every current user and
  active directed edge for totals and the optional Show all view, while the
  visible default is a Build workflow rooted at a user chosen by the operator.
  Set operations may replace the current visible view with a computed result.
- Select the provider with `GRAMSLEUTH_DATABASE_PROVIDER=sqlite|postgresql`.
  PostgreSQL requires `DATABASE_URL`; credentials must not be logged or
  committed.
- Repository and import service methods exposed above the driver layer are
  asynchronous for compatibility with a network database.

## Final SQLite schema

Place the following in `backend/database/schema.sql`:

```sql
-- Run this for every SQLite connection, not only during schema creation.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY
        CHECK (version <> ''),
    checksum TEXT NOT NULL
        CHECK (
            length(checksum) = 64
            AND checksum NOT GLOB '*[^0-9a-f]*'
        ),
    applied_at INTEGER NOT NULL
        CHECK (applied_at >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS users (
    -- Digit-only TEXT prevents JavaScript precision loss for large IDs.
    id TEXT PRIMARY KEY
        CHECK (id <> '' AND id NOT GLOB '*[^0-9]*'),

    -- May be NULL for an ID-only placeholder discovered through an edge.
    username TEXT COLLATE NOCASE,
    name TEXT,

    -- Store only infrequently queried or source-specific attributes here.
    -- Frequently searched attributes should receive dedicated columns.
    metadata TEXT
        CHECK (metadata IS NULL OR json_valid(metadata)),

    -- Unix timestamps in milliseconds.
    first_seen_at INTEGER NOT NULL
        CHECK (first_seen_at >= 0),
    last_seen_at INTEGER NOT NULL
        CHECK (last_seen_at >= first_seen_at),
    updated_at INTEGER NOT NULL
        CHECK (updated_at >= 0)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username
    ON users(username COLLATE NOCASE)
    WHERE username IS NOT NULL;

-- Helps exact and prefix-oriented name searches. Add SQLite FTS5 later if
-- efficient substring or fuzzy name searching becomes necessary.
CREATE INDEX IF NOT EXISTS idx_users_name
    ON users(name COLLATE NOCASE);

-- Records accepted snapshots for auditability and idempotency. import_id is an
-- opaque, producer-assigned stable ID. payload_hash is a lowercase SHA-256 hex
-- digest of the normalized snapshot envelope and records.
CREATE TABLE IF NOT EXISTS snapshot_imports (
    import_id TEXT PRIMARY KEY
        CHECK (import_id <> ''),
    payload_hash TEXT NOT NULL
        CHECK (
            length(payload_hash) = 64
            AND payload_hash NOT GLOB '*[^0-9a-f]*'
        ),
    subject_id TEXT NOT NULL,
    direction TEXT NOT NULL
        CHECK (direction IN ('followers', 'following', 'both')),
    snapshot_at INTEGER NOT NULL
        CHECK (snapshot_at >= 0),
    imported_at INTEGER NOT NULL
        CHECK (imported_at >= 0),

    FOREIGN KEY (subject_id)
        REFERENCES users(id)
        ON DELETE RESTRICT
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshot_imports_timestamp
    ON snapshot_imports(snapshot_at);

-- The one-row global watermark prevents a late snapshot in either graph
-- direction from reversing newer evidence about the same edge.
CREATE TABLE IF NOT EXISTS import_state (
    singleton INTEGER PRIMARY KEY
        CHECK (singleton = 1),
    last_snapshot_at INTEGER NOT NULL
        CHECK (last_snapshot_at >= 0)
) STRICT;

-- One row represents one uninterrupted period in which follower_id followed
-- followed_id. ended_at IS NULL means the relationship currently exists.
CREATE TABLE IF NOT EXISTS follow_periods (
    period_id INTEGER PRIMARY KEY,

    follower_id TEXT NOT NULL,
    followed_id TEXT NOT NULL,

    first_seen_at INTEGER NOT NULL
        CHECK (first_seen_at >= 0),
    last_seen_at INTEGER NOT NULL
        CHECK (last_seen_at >= first_seen_at),
    ended_at INTEGER,

    FOREIGN KEY (follower_id)
        REFERENCES users(id)
        ON DELETE CASCADE,

    FOREIGN KEY (followed_id)
        REFERENCES users(id)
        ON DELETE CASCADE,

    CHECK (follower_id <> followed_id),
    CHECK (ended_at IS NULL OR ended_at >= first_seen_at),
    CHECK (ended_at IS NULL OR last_seen_at <= ended_at)
) STRICT;

-- Current outgoing lookup and protection against duplicate current edges.
CREATE UNIQUE INDEX IF NOT EXISTS idx_follow_periods_active_edge
    ON follow_periods(follower_id, followed_id)
    WHERE ended_at IS NULL;

-- Current incoming lookup. It indexes the same current edges in reverse order.
CREATE INDEX IF NOT EXISTS idx_follow_periods_current_incoming
    ON follow_periods(followed_id, follower_id)
    WHERE ended_at IS NULL;

-- Outgoing history and history for one specific directed pair.
CREATE INDEX IF NOT EXISTS idx_follow_periods_outgoing_history
    ON follow_periods(follower_id, followed_id, first_seen_at);

-- Incoming history.
CREATE INDEX IF NOT EXISTS idx_follow_periods_incoming_history
    ON follow_periods(followed_id, follower_id, first_seen_at);
```

The project requires SQLite 3.37 or newer because the schema uses `STRICT`
tables. The SQLite build must also include JSON functions for `json_valid`.

## Relationship-history model

An active/current relationship is a `follow_periods` row where:

```sql
ended_at IS NULL
```

Example lifecycle:

```text
Snapshot 1: A follows B
    -> Insert period 1 with ended_at = NULL

Snapshot 2: A still follows B
    -> Update period 1.last_seen_at

Snapshot 3: A no longer follows B
    -> Set period 1.ended_at to the snapshot timestamp

Snapshot 4: A follows B again
    -> Insert period 2 with ended_at = NULL
```

Repeated observations do not create repeated rows while an edge stays active.
Relationship-period storage grows when relationships start, end, or restart—not
once per snapshot. The smaller `snapshot_imports` audit table grows once per
accepted snapshot.

## Complete-snapshot import rules

### Required snapshot input contract

The importer accepts a normalized envelope with these fields:

```ts
interface InstagramSnapshot {
  importId: string;            // Stable across retries of the same snapshot.
  subject: SnapshotUser;       // Must contain the permanent Instagram ID.
  snapshotAt: number;          // Unix milliseconds from the producer.
  following: { complete: true; users: SnapshotUser[] };
  followers: { complete: true; users: SnapshotUser[] };
}
```

The producer may set either `complete: true` only after it has followed that
direction's pagination to the terminal page and retained every page
successfully. This initial importer requires both directions to be complete and
records the audit row with `direction = 'both'`. Missing, false, or unverifiable
completeness must be rejected or handled by a separate non-authoritative
observation path that never ends relationships.

Validate the entire envelope before opening the transaction. Require a nonempty
`importId`, a safe nonnegative integer timestamp, digit-only string IDs, both
complete direction objects, and arrays of valid records. Reject two different IDs
claiming the same case-insensitive username in one snapshot. Normalize exact
duplicate records by ID only when their data agrees; otherwise reject them.
Compute `payloadHash` as a lowercase SHA-256 digest of a documented canonical
serialization of the normalized envelope and records.

Import each snapshot inside one database transaction:

```sql
BEGIN IMMEDIATE;
-- Detect an exact replay or conflicting reuse of importId.
-- Reject a new snapshot unless snapshotAt is greater than the global watermark.
-- Upsert users.
-- Refresh edges present in the snapshot.
-- Insert newly active edges.
-- End active edges missing from the complete snapshot.
-- Insert snapshot_imports and advance import_state.
COMMIT;
```

If validation or any database operation fails, roll back the entire import.

Use the envelope's one `snapshotAt` value for every operation belonging to the
same snapshot. The producer, not the importer, assigns it when collection
finishes successfully.

Before changing users or edges:

1. If `importId` exists with the same `payloadHash` and immutable envelope
   fields, return the prior successful result without applying changes.
2. If `importId` exists with different content, reject it.
3. If this is a new import and `snapshotAt` is less than or equal to the value
   in `import_state`, reject it as stale or ambiguously ordered.

The `BEGIN IMMEDIATE` transaction serializes this check with advancing the
watermark. Insert the audit row and update (or initially insert) the singleton
watermark only after all user and relationship changes succeed, in the same
transaction.

### Upsert a user

```sql
INSERT INTO users (
    id,
    username,
    name,
    metadata,
    first_seen_at,
    last_seen_at,
    updated_at
)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
    username = CASE
        WHEN excluded.updated_at >= users.updated_at
        THEN COALESCE(excluded.username, users.username)
        ELSE users.username
    END,
    name = CASE
        WHEN excluded.updated_at >= users.updated_at
        THEN COALESCE(excluded.name, users.name)
        ELSE users.name
    END,
    metadata = CASE
        WHEN excluded.updated_at >= users.updated_at
        THEN COALESCE(excluded.metadata, users.metadata)
        ELSE users.metadata
    END,
    first_seen_at = MIN(users.first_seen_at, excluded.first_seen_at),
    last_seen_at = MAX(users.last_seen_at, excluded.last_seen_at),
    updated_at = MAX(users.updated_at, excluded.updated_at);
```

If imports contain partial metadata, merge it intentionally in TypeScript
instead of overwriting known fields with missing values.

Referenced follower/following users must exist in `users` before inserting an
edge. Insert a minimal user record with a null username when the snapshot only
supplies an ID, then enrich it when profile data becomes available.

Before assigning non-null usernames, reconcile the incoming ID-to-username map
as a batch. If an incoming username is currently owned by a different ID and
the incoming profile observation is at least as new as that row's `updated_at`,
clear the stale owner's username before assigning it to the incoming permanent
ID. If the incoming observation is older, retain the current ownership and do
not apply that incoming username. This two-phase reconciliation must happen
inside the import transaction so valid username transfers and swaps do not
violate `idx_users_username` midway through the batch.

### Refresh or create an active edge

First try to refresh it:

```sql
UPDATE follow_periods
SET last_seen_at = ?
WHERE follower_id = ?
  AND followed_id = ?
  AND ended_at IS NULL;
```

If no row was updated, insert a new period:

```sql
INSERT INTO follow_periods (
    follower_id,
    followed_id,
    first_seen_at,
    last_seen_at,
    ended_at
)
VALUES (?, ?, ?, ?, NULL);
```

### End relationships missing from a snapshot

A snapshot is authoritative only for the subject and direction it describes:

- A complete `following` list for N can end missing edges where
  `follower_id = N`.
- A complete `followers` list for N can end missing edges where
  `followed_id = N`.
- It must not end unrelated edges elsewhere in the graph.

Load the snapshot's IDs into a temporary table to handle large and empty lists
without generating an enormous `NOT IN (?, ?, ...)` clause:

```sql
CREATE TEMP TABLE IF NOT EXISTS snapshot_ids (
    id TEXT PRIMARY KEY
) WITHOUT ROWID;

DELETE FROM snapshot_ids;
-- Bulk insert the IDs present in the applicable snapshot direction.
```

For a complete following snapshot belonging to N:

```sql
UPDATE follow_periods
SET ended_at = ?
WHERE follower_id = ?
  AND ended_at IS NULL
  AND NOT EXISTS (
      SELECT 1
      FROM snapshot_ids s
      WHERE s.id = follow_periods.followed_id
  );
```

For a complete followers snapshot belonging to N:

```sql
UPDATE follow_periods
SET ended_at = ?
WHERE followed_id = ?
  AND ended_at IS NULL
  AND NOT EXISTS (
      SELECT 1
      FROM snapshot_ids s
      WHERE s.id = follow_periods.follower_id
  );
```

Clear or drop the temporary table before processing the next direction.

## Core graph queries

### Who does N currently follow?

```sql
SELECT u.*
FROM follow_periods fp
JOIN users u ON u.id = fp.followed_id
WHERE fp.follower_id = ?
  AND fp.ended_at IS NULL
ORDER BY u.username IS NULL,
         u.username COLLATE NOCASE,
         u.id
LIMIT ? OFFSET ?;
```

### Who currently follows N?

```sql
SELECT u.*
FROM follow_periods fp
JOIN users u ON u.id = fp.follower_id
WHERE fp.followed_id = ?
  AND fp.ended_at IS NULL
ORDER BY u.username IS NULL,
         u.username COLLATE NOCASE,
         u.id
LIMIT ? OFFSET ?;
```

### Relationship history for A following B

```sql
SELECT *
FROM follow_periods
WHERE follower_id = ?
  AND followed_id = ?
ORDER BY first_seen_at DESC;
```

### Users followed by both N1 and N2

```sql
SELECT followed_id
FROM follow_periods
WHERE follower_id = ? AND ended_at IS NULL

INTERSECT

SELECT followed_id
FROM follow_periods
WHERE follower_id = ? AND ended_at IS NULL;
```

SQLite supports `UNION`, `INTERSECT`, and `EXCEPT` for graph set operations.
Join the resulting IDs to `users` when full profiles are required.

## TypeScript domain model

```ts
type UserId = string;

interface User {
  id: UserId;
  username: string | null;
  name: string | null;
  metadata: Record<string, unknown> | null;
  firstSeenAt: number;
  lastSeenAt: number;
  updatedAt: number;
}

interface FollowPeriod {
  periodId: number;
  followerId: UserId;
  followedId: UserId;
  firstSeenAt: number;
  lastSeenAt: number;
  endedAt: number | null;
}
```

Never convert an Instagram ID with `Number(id)`. Validate that it contains only
digits and keep it as a string throughout JSON parsing, TypeScript, SQL binding,
API serialization, and frontend state.

## Graph concepts

For a current graph:

```text
outgoing(N) = users N currently follows
incoming(N) = users currently following N
```

Useful compositions include:

```text
outgoing(N1) UNION outgoing(N2)
outgoing(N1) INTERSECT outgoing(N2)
outgoing(N1) EXCEPT outgoing(N2)

incoming(N1) INTERSECT incoming(N2) INTERSECT incoming(N3)

(outgoing(N1) INTERSECT outgoing(N2)) EXCEPT incoming(N3)
```

Execute large set operations in SQL. TypeScript `Set<UserId>` operations are
appropriate only for already-loaded, bounded result sets.

## Search behavior

- ID lookup uses `users.id`.
- Exact username lookup uses the case-insensitive unique username index.
- The basic name index supports exact or prefix-oriented searches.
- Add FTS5 if efficient word, substring, or fuzzy name search is needed.
- Promote frequently searched metadata fields into regular typed columns with
  their own indexes. Do not expect arbitrary JSON searches to scale by default.
- Parameterize every query; never concatenate user input into SQL.

## Backend responsibilities

The backend should own:

- JSON validation and normalization
- Transactional snapshot imports
- User upserts
- Follow-period lifecycle changes
- Current incoming/outgoing queries
- Historical queries
- Union/intersection/difference operations
- Pagination and result limits
- API input validation
- Provider-neutral asynchronous service interfaces
- Provider-specific migrations and SQL implementations
- Bounded PostgreSQL connection pooling for external hosting

The selected persistent database remains the source of truth. The browser may
hold the complete current graph as disposable render state, but the backend
must not maintain a second authoritative in-memory graph or use browser state
for imports, history, or set calculations.

## Local and external database deployment

Local mode uses `node:sqlite` and defaults to
`backend/data/gramsleuth.sqlite`. External mode uses managed PostgreSQL through a
bounded pool. The two implementations must preserve the same user identity,
relationship-period, replay, watermark, pagination, and set-operation behavior.

PostgreSQL uses provider-specific migrations under
`backend/database/postgresql/migrations/`. Its schema uses `JSONB`, expression
indexes on `lower(username)`, partial active-edge indexes, and an `import_lock`
singleton row. Every PostgreSQL import must lock that row with `FOR UPDATE` and
use one pooled client from `BEGIN` through `COMMIT` or `ROLLBACK`.

The guarded SQLite-to-PostgreSQL transfer command opens the source read-only,
checks foreign keys, applies target migrations, refuses a nonempty target, and
copies users, periods, import audits, and watermark in one PostgreSQL
transaction. It preserves `period_id` values and resets the target identity
sequence. Keep the SQLite backup read-only until query parity is verified.

## Frontend responsibilities

The frontend should:

- Search for users
- Select one or more users
- Cache every current user and active edge for totals and Show all
- Start the visible graph from a chosen root user and progressively expand that
  user's complete Followers and Following connections
- Request current or historical graph results from the backend
- Display directed edges clearly
- Offer union, intersection, and difference operations
- Traverse backend pages until Followers, Following, and set-operation results
  are complete
- Allow a computed set result to replace the current view and provide Show all
  as a way to restore the complete current graph

Sigma.js or Cytoscape.js are appropriate visualization candidates, but the
database and API should be built before choosing the renderer.

## First implementation sequence

1. Create the root `backend/` and `frontend/` directories.
2. Add `backend/database/schema.sql` using the schema above.
3. Initialize the TypeScript backend.
4. Choose a SQLite driver and ensure foreign keys are enabled on every
   connection.
5. Add checksummed, numbered migrations plus migration and schema-initialization
   commands. Never edit an applied migration; add the next numbered file.
6. Implement the normalized snapshot envelope, canonical payload hashing,
   completeness verification, and producer-side terminal-page requirement.
7. Implement the transactional snapshot importer.
8. Test first-follow, unchanged-follow, unfollow, re-follow, empty complete
   snapshot, rollback, duplicate prevention, and both graph directions.
9. Add current and historical repository queries.
10. Add set-operation queries and then expose them through an API.
11. Build the frontend against the API.

## Important test cases

- Large numeric Instagram IDs survive a full JSON-to-database-to-API round trip
  without changing.
- A duplicate current edge is rejected.
- Repeated snapshots of an unchanged edge update one period rather than adding
  rows.
- An unfollow closes the active period.
- A later re-follow creates a new active period.
- A complete empty list closes every applicable active edge for that subject
  and direction.
- A followers snapshot does not incorrectly close outgoing relationships.
- A following snapshot does not incorrectly close incoming relationships.
- A failed import rolls back all user and relationship changes.
- Incoming and outgoing queries return the correct side of each directed edge.
- A truncated or unverified snapshot cannot close relationships.
- Replaying the same `importId` and payload is an idempotent no-op.
- Reusing an `importId` with different content is rejected.
- A new snapshot at or before the global watermark is rejected without changes.
- Duplicate IDs with conflicting record data are rejected.
- A username rename, transfer, or swap preserves unique current ownership by
  permanent ID without causing a mid-import uniqueness failure.
- Pagination remains deterministic when several returned users have null
  usernames.
