# Gramsleuth Search Kit

**Rust desktop** — [Install the portable client](docs/getting-started/portable.md) or [run from source](docs/getting-started/rust-desktop.md).

Gramsleuth imports complete Instagram follower and following snapshots into
either local SQLite or managed PostgreSQL. It stores directed relationships,
retains follow/unfollow history, and supports search, historical queries, and
graph set operations.

The implementation is being built from
[`GRAMSLEUTH_PROJECT_BRIEF.md`](GRAMSLEUTH_PROJECT_BRIEF.md). This README is the
living operational guide and should be updated whenever the data contract,
commands, schema, architecture, or behavior changes.

For a start-to-finish setup and import walkthrough, see
the [desktop quickstart](docs/getting-started/quickstart.md).

For completed work, design decisions, limitations, and next-owner context, see
[`HANDOFF.md`](HANDOFF.md).

## Current status

Implemented:

- Strict SQLite schema for users, snapshot audits, import ordering, and follow
  periods
- Checksummed, numbered, transactional SQLite migrations
- TypeScript database initialization and connection handling
- Versioned JSON snapshot types and runtime validation
- Transactional ingestion of complete following and follower lists
- Idempotent replay detection and stale-snapshot rejection
- Username rename and transfer handling
- Follow, unfollow, and re-follow history
- Automated validator and importer tests
- Exact user lookup plus ranked username, permanent-ID, and name-prefix search
- Current, historical, as-of-time, and per-user follower-change repositories
- Union, intersection, and difference graph queries
- Stable bounded pagination across repository result sets
- Provider-neutral asynchronous data-service interfaces
- Local SQLite as the zero-configuration default
- Optional managed PostgreSQL with pooling, migrations, imports, and queries
- Guarded SQLite-to-PostgreSQL data transfer
- Complete Python snapshot producer using authenticated web pagination
- Redis-backed, leased, bounded-depth crawler with multi-worker collection,
  ordered automatic imports, proxy/session controls, and CLI command-and-control
- Split-service Docker Compose deployment for the frontend, backend, Redis,
  crawler importer, independently credentialed workers, and optional PostgreSQL
- HTTP API with health/readiness, user, relationship, graph, and snapshot routes
- Request IDs, structured request logs, JSON errors, body limits, optional
  bearer authentication, and graceful shutdown
- Sigma.js WebGL and Graphology frontend with progressively revealed directed
  nodes and edges, unconnected-pair repulsion, adjustable connected-node
  attraction, view-specific force-directed dispersion, a controlled Barnes-Hut
  ForceAtlas2 worker for large views, camera controls, and a responsive user
  inspector
- Space-activated user and set-operation search, complete relationship loading,
  transactional snapshot import, retained SQL-export support, and current-camera
  PNG export
- Graph-view API responses that include canonical directed evidence edges for
  every set-operation result page, plus a complete-current-graph response

Not implemented yet:

- Nested or mixed-operator set-expression execution
- Production authentication beyond the containerized same-origin proxy
- Live browser profiling and automated end-to-end interaction tests
- Live Redis deployment validation, crawler admin panel, and a true
  mobile-session scraper transport
- Live PostgreSQL service verification and production backup/restore procedures

## Repository structure

```text
backend/
  database/
    schema.sql                 SQLite source schema
    migrations/               Immutable numbered migrations
    postgresql/migrations/     Managed PostgreSQL migrations
  examples/
    snapshot.example.json      Valid import example
  src/
    database/                  Connection and initialization
    domain/                    TypeScript data types
    import/                    Validator, importer, and CLI
    http/                      HTTP configuration, routes, and server lifecycle
    repositories/              User, relationship, and graph queries
    services/                  Provider-neutral database service boundary
    tests/                     Automated tests

bot/
  scraper/                     Standalone Python Instagram snapshot producer
  crawler/                     Redis-backed recursive crawler and ordered importer

frontend/                      Vite, React, Sigma.js, and Graphology UI
docker/README.md               Container setup, scaling, backup, and operations
compose.yaml                   Default SQLite container stack
GRAMSLEUTH_PROJECT_BRIEF.md     Architecture and implementation brief
```

The Python scraper produces the version 1 JSON envelope required by the
TypeScript importer. Collected files remain ignored local data.

## Requirements

- Node.js 22.13 or newer
- npm
- Python 3.10 or newer for snapshot collection
- A SQLite build with `STRICT` table and JSON-function support
- Optional PostgreSQL service and connection URL for external hosting
- Optional Docker Engine/Desktop with Compose v2 for the containerized stack

The backend currently uses Node's built-in `node:sqlite` API. Node 22 reports an
experimental-feature warning when it loads; the warning does not mean an import
failed.

## Backend setup

From the repository root:

```powershell
cd backend
npm install
npm run db:init
```

The default database is:

```text
backend/data/gramsleuth.sqlite
```

To use another database, set `GRAMSLEUTH_DATABASE_PATH` before running a
database command:

```powershell
$env:GRAMSLEUTH_DATABASE_PATH = 'C:\path\to\gramsleuth.sqlite'
npm run db:init
```

Generated SQLite files, build output, dependencies, `.env`, and collected data
are excluded from Git.

## Frontend setup

The frontend is a separate Vite application. Start the backend API first, then
open a second PowerShell window from the repository root:

```powershell
cd frontend
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. The development server proxies `/api` and
`/health` to `http://127.0.0.1:3000`, so the backend does not need permissive
cross-origin settings for local use.

The current local frontend expects the API to run without
`GRAMSLEUTH_API_KEY`. A production deployment should keep the browser and API
on one HTTPS origin and enforce authentication at that boundary rather than
embedding a bearer key in frontend files.

## Container setup

The containerized workflow builds separate frontend, backend, and crawler
images, then runs Redis, the ordered importer, and optional independently
credentialed workers through Compose. Nginx provides a same-origin API proxy and
injects the backend key without exposing it to browser JavaScript.

Start with [`docker/README.md`](docker/README.md). The default stack uses
persistent SQLite; `compose.postgres.yaml` switches the backend to a persistent
local PostgreSQL service. Only the frontend port is published.

On startup, the explorer caches the complete current network for totals and
**Show all**, but opens with an empty canvas. Choose **Build**, search by
username, permanent Instagram ID, or name, and select a root user. That user
and its follower/following neighborhood are built progressively to the
inspector's **Depth of Recursion** setting (default 1).
Select another node to inspect it, view its complete relationship lists, or
expand either direction into the graph. The node count in the lower-left corner
shows what percentage of the complete network is currently built.
Beside the layout state, a second percentage reports how much of the current
requested view has actually reached the renderer.

Press Space while focus is outside an input or dialog for general search.
Username and ID prefix matches are ranked alongside exact matches. Use Up/Down
to move through results and Enter to select the highlighted user. Successful
chosen users are retained as recent-search shortcuts in the palette, whose input
is left-aligned for faster scanning. Choosing a recent user immediately opens
that user instead of copying the identifier into the search field. History is
session-only and clears when the page is refreshed. If the user is
not already visible, the app builds outward from that user. Followers and
Following lists automatically retrieve all backend pages, and **Show all**
progressively renders the complete cached graph. The same palette accepts
same-direction set equations. The examples are clickable and load directly into
the input in both general Search and the landing-page **Choose a root user**
chooser; the root chooser can execute the loaded equation as the initial view:

```text
following(@alice) & following(@bob)
followers(@alice) | followers(@bob)
following(@alice) - following(@bob)
```

Version 1 supports one direction and one operator per equation. Set operations
execute in the backend. The frontend walks every `/api/v1/graph/view` result
page, then displays only the result users and nodes participating in their
current directed evidence edges. Escape clears the current selection and Ctrl+A
selects every displayed Subject. Shift+click toggles additional nodes and
shows the union of their reciprocal groups; Ctrl+click toggles a node and
shows only reciprocal groups shared by every selected node. The header relationship layer applies to that selection, or to
all displayed nodes when nothing is selected. Following means users the subject
follows; Followers means users who follow the subject; Mutual filters the canvas
to pairs with edges in both directions, includes reciprocal links among mutual
neighbors so their triangles form, and turns off Followers and Following for
the same scope. Collapsing a layer also removes nodes
that are no longer retained by another visible relationship. Any user owning an
active relationship layer is rendered in yellow as a Subject when that user was
an explicit selection target. The all-node fallback does not promote generated neighbors.

Interconnections are shown by default. The empty inspector offers **Regular
view**, **Only interconnections**, and **No interconnections** without rebuilding the graph or resetting established node
positions. A Connected Selection is a maximal fully reciprocal group: every pair
follows one another. The Interconnection Strength input defaults to 3 and can be
raised to isolate groups of at least 4, 5, or more users. Only interconnections
displays only qualifying users and edges. Connected Selections use distinct
colors, can overlap, and may share users. Clicking a user highlights every
qualifying selection containing that user and removes color from other groups.
Shift+click unions reciprocal groups; Ctrl+click intersects them.
Intersection colors every edge in each reciprocal group shared by all selected
nodes, including edges between other members of that group; those edges are
group context rather than unrelated matches. Reciprocal edges merely touching a
selected node remain neutral when they are outside the intersection.
Active Subject nodes retain yellow.
Regular View has an optional reciprocal-group coloring toggle. When a user is
selected, its **Reciprocal Groups** disclosure lists every qualifying group and
lets each group's colored edges be changed to plain edges independently. Groups
can also be given a session name. Names are stored against the group's canonical
member set, so the same name appears when the panel is opened from any member.
The main group row remains a quick color toggle; its adjacent dropdown provides
the color toggle again, custom color selection, rename, searchable member list,
and Outline mode. Outline mode renders a deterministic Hamiltonian cycle around
the group instead of every reciprocal clique edge while retaining the complete
clique for layout physics and analysis.

The graph uses an unbounded coordinate plane whose natural footprint grows with
node count. Use `+` and `-` to zoom and Backspace to fit the displayed graph;
mouse-wheel zoom remains available and double-click zoom is disabled. Hold the
middle mouse button over a node to move it without changing left-drag panning.
Each graph starts from the selected user or
the alphabetically first user, then reveals one node at a time by walking
connections before unrelated components. Mouse behavior is limited to node
selection, left-dragging the view, and scrolling to zoom. The exact layout only
repels node pairs without a displayed connection; connected pairs pull together
without a short-range spring push. Layout controls include dispersion from
0–300, attraction from 0–200, node size, line thickness, and Username Tolerance for
controlling how far zoomed-out labels remain visible. Connected-neighbor and
reciprocal-group usernames follow the same zoom-aware threshold, and every
eligible node participates in label rendering without Sigma's low-density
omissions. Every visible username has a persistent white background rather than a hover-only
background. Edges use antialiased, thickness-aware WebGL geometry at every zoom
level, so Line thickness remains effective after simplified edge rendering begins.
The small-graph solver reuses packed physics buffers instead of rebuilding maps
each frame. Larger layouts compute several ForceAtlas2 iterations for each
published worker result, yield briefly between batches, and synchronize renderer
positions less often as graph size increases or movement settles. Barnes-Hut
accuracy relaxes as the graph grows, collision-size adjustment is skipped above
2,500 nodes. Reciprocal pairs keep both directed data records for filters and
exports, but render as one mutual line and share one weighted physics spring.
Progressive large graphs retain
their layout controller and refresh compact worker matrices in topology batches,
keeping rendering and input responsive.
The centered footer key uses matching
colored dots for Subject, Result, and Connected Selection and labels edge
direction as `→ Follows`; its shortcut tips include middle-drag node movement,
Shift+click union and
Ctrl+click intersection,
Ctrl+A Subject selection, `Ctrl+Z` undo, Escape deselection, and Tab panel
toggle. The inspector keeps Username, Name, and Instagram ID together in one
identity box and anchors its observation timestamps at the bottom.

Build and Import snapshot sit immediately to the right of the Gramsleuth title.
The wider centered search has Show all directly on its left and Pause, Re-run,
and Reset directly on its right. The relationship-layer scope and Followers,
Following, and Mutual buttons sit immediately left of Clear; Clear, Clean, and
Save image occupy the right side of the header.
Clear empties the displayed graph without changing stored data and participates
in graph undo. Clean retains the selected nodes and every qualifying reciprocal
group containing them while temporarily hiding everything else; it can be
applied again to the current cleaned subset. Selecting another qualifying group
while Clean is active narrows that subset, and Fit uses the new bounds. Clicking
empty canvas preserves both selection and Clean state.
The SQL-export implementation remains available even though its header button is removed.
Starting Build first
clears the displayed graph, then opens the root chooser. Tab hides or shows the
inspector; there is no close button. With no selected user, the inspector exposes
Layout, all three interconnection modes, Interconnection Strength, the Regular
View reciprocal-color toggle, and Depth of Recursion. The graph
background is gradient-only, without the former grid pattern. With a user
selected, the Changes disclosure lists followers gained and lost between that
user's latest two follower-capable snapshots. Followers and Following each offer
a complete-list `.txt` export beside **Add all users to graph**. Following,
Followers, and Changes each have a client-side panel search that filters their
complete loaded lists by username, name, or Instagram ID without capping them.

`Ctrl+Z`/`Cmd+Z` prevents browser navigation and restores the previous graph
view state, including node/group selection, Clean scope, reciprocal coloring,
reciprocal-group names/custom colors/outlines, interconnection mode/strength,
recursion depth, relationship expansions, and the complete node-position
snapshot from the most recent middle-button drag.

## Database deployment modes

Gramsleuth supports two database providers through the same asynchronous service
contract. SQLite remains the default, so existing local commands continue to
work without environment configuration.

### Local SQLite

Create `backend/.env` only if you want to override the defaults:

```dotenv
GRAMSLEUTH_DATABASE_PROVIDER=sqlite
GRAMSLEUTH_DATABASE_PATH=C:\path\to\gramsleuth.sqlite
```

Without those settings, the database remains
`backend/data/gramsleuth.sqlite`.

### Managed PostgreSQL

Copy `backend/.env.example` to `backend/.env` and configure:

```dotenv
GRAMSLEUTH_DATABASE_PROVIDER=postgresql
DATABASE_URL=postgresql://user:password@host:5432/database?sslmode=require
GRAMSLEUTH_DB_POOL_MAX=10
```

Use the exact connection and TLS parameters supplied by the database provider.
Do not commit `.env` or print `DATABASE_URL`; it normally contains credentials.

Then initialize the external database normally:

```powershell
cd backend
npm run db:init
```

The CLI reports `"provider": "postgresql"` but never prints the connection
string. PostgreSQL operations use a bounded connection pool. Imports acquire a
dedicated database lock row and keep one pooled client for the entire
transaction.

### Moving existing local data to PostgreSQL

The target must be empty. Configure `DATABASE_URL` and optionally specify the
source file:

```dotenv
DATABASE_URL=postgresql://user:password@host:5432/database?sslmode=require
GRAMSLEUTH_SOURCE_SQLITE_PATH=C:\path\to\gramsleuth.sqlite
```

Back up the SQLite file, stop imports, and run:

```powershell
cd backend
npm run db:transfer:postgresql
```

The transfer command:

- Opens SQLite read-only and checks its foreign keys
- Applies PostgreSQL migrations
- Refuses to continue unless all target data tables are empty
- Copies users, follow periods, import audits, and the watermark in batches
- Preserves relationship-period IDs and resets the PostgreSQL identity sequence
- Uses one PostgreSQL transaction and leaves SQLite unchanged

After transfer, run representative user, relationship, history, and set queries
against both databases before switching production configuration. Keep the
SQLite backup read-only until the external deployment is verified.

## Expected JSON format

Each JSON file represents one subject user and complete relationship lists in
both directions. Use
[`backend/examples/snapshot.example.json`](backend/examples/snapshot.example.json)
as the starting template.

```json
{
  "schemaVersion": 1,
  "importId": "instagram-12345678901234567890-2026-07-19T22:30:00.000Z",
  "snapshotAt": 1784490600000,
  "subject": {
    "id": "12345678901234567890",
    "username": "example_user",
    "name": "Example User"
  },
  "following": {
    "complete": true,
    "users": [
      {
        "id": "22222222222222222222",
        "username": "person_a",
        "name": "Person A"
      }
    ]
  },
  "followers": {
    "complete": true,
    "users": [
      {
        "id": "33333333333333333333",
        "username": "person_b",
        "name": "Person B"
      }
    ]
  }
}
```

### Field reference

| Field | Required | Meaning |
|---|---:|---|
| `schemaVersion` | Yes | Must currently equal `1`. |
| `importId` | Yes | Stable, nonempty ID for this collected bundle. Reuse it only when retrying the exact same bundle. |
| `snapshotAt` | Yes | Safe, nonnegative Unix timestamp in milliseconds, assigned after both lists are collected successfully. |
| `subject` | Yes | Instagram account whose relationships were collected. |
| `following` | Yes | Accounts followed by the subject. |
| `followers` | Yes | Accounts that follow the subject. |
| `complete` | Yes | Must be literal `true`; it certifies that collection reached the terminal page for that direction. |
| `users` | Yes | Array of user records. An empty complete array is authoritative. |
| `id` | Yes | Permanent Instagram ID as a quoted, digit-only string. |
| `username` | Yes | Current username as a string, or `null` when unknown. |
| `name` | Yes | Display name as a string, or `null` when unknown. |

### Relationship direction

| JSON location | Stored edge |
|---|---|
| `following.users` | `subject -> listed user` |
| `followers.users` | `listed user -> subject` |

`A -> B` means A follows B. Incoming and outgoing relationships are two views
of the same stored directed edge.

### Validation and safety rules

- Instagram IDs must always be JSON strings. Numeric IDs are rejected because
  JavaScript numbers can silently change large IDs.
- IDs must be nonempty and contain digits only.
- `username` and `name` are required fields but may be `null`.
- Both `complete` fields must be `true`. A partial or interrupted scrape must
  never claim completeness.
- A complete empty list closes every currently active relationship for that
  subject and direction.
- The subject cannot appear in either of its own relationship lists.
- Exact duplicate records are normalized when they agree. Conflicting records
  for the same ID are rejected.
- Two different IDs cannot claim the same case-insensitive username in one
  snapshot.
- Unknown fields are rejected for schema version 1 rather than silently
  ignored.
- Relationship-list ordering does not affect the canonical payload hash.

Completeness is especially important: any ID missing from a complete list is
treated as an ended relationship. The collector may set `complete: true` only
after it has successfully retained every page through Instagram's terminal
pagination cursor.

## Importing JSON

Initialize the database once, then import a file:

```powershell
cd backend
npm run db:init
npm run db:import -- examples/snapshot.example.json
```

A successful first import returns a summary similar to:

```json
{
  "status": "imported",
  "importId": "instagram-12345678901234567890-2026-07-19T22:30:00.000Z",
  "payloadHash": "...",
  "usersUpserted": 3,
  "edgesRefreshed": 0,
  "periodsStarted": 2,
  "periodsEnded": 0
}
```

An exact retry returns `"status": "replayed"` and makes no changes.

### Import ordering

New imports must have a `snapshotAt` strictly greater than the global database
watermark. This prevents late files from reversing newer relationship evidence.

- Same `importId` and identical normalized payload: idempotent replay
- Same `importId` with different content: rejected
- New `importId` with `snapshotAt` at or below the watermark: rejected
- New `importId` with a newer timestamp: imported

The producer should assign `snapshotAt` after both lists finish successfully.
Two different bundles must not share the same millisecond timestamp.

### Transaction behavior

Each bundle is applied inside one `BEGIN IMMEDIATE` transaction:

1. Validate and normalize the complete JSON document.
2. Compute its canonical SHA-256 payload hash.
3. Check for a replay, conflicting `importId`, or stale timestamp.
4. Reconcile current username ownership by permanent Instagram ID.
5. Upsert the subject and every listed user.
6. Refresh, start, or end outgoing relationships.
7. Refresh, start, or end incoming relationships.
8. Record the import audit row and advance the global watermark.
9. Commit everything together.

Any failure rolls back all user, relationship, audit, and watermark changes.

## Relationship history

The `follow_periods` table stores one row for each uninterrupted period in which
one user followed another:

```text
first observation -> active period with ended_at = NULL
later observation -> update last_seen_at
missing from a newer complete snapshot -> set ended_at
later re-follow -> create a new active period
```

Repeated snapshots do not create duplicate period rows while an edge remains
active.

## Repository query layer

The backend currently exposes repository classes for use by the future API:

- `UserRepository`: ID lookup, exact case-insensitive username lookup, and
  case-insensitive name-prefix search
- `RelationshipRepository`: current incoming/outgoing relationships,
  incoming/outgoing relationships at a timestamp, and directed-pair history
- `GraphRepository`: current union, intersection, and difference across incoming
  or outgoing relationship sets

Repository pages default to 50 records and allow at most 200. Results use stable
secondary ID ordering, including when usernames are null. Queries request one
extra row to report `hasMore` without loading unbounded result sets.

Historical intervals are treated as half-open: a period is present at time `t`
when `first_seen_at <= t` and `ended_at` is null or greater than `t`.

Graph operations accept at most 20 unique subject IDs. Union accepts one or more
subjects; intersection and difference require at least two. Difference is
evaluated from the first subject against every later subject.

## HTTP API

Start the API from `backend/`:

```powershell
npm run api:start
```

The server defaults to `http://127.0.0.1:3000`, applies pending migrations
before listening, and uses the database provider selected by `backend/.env`.
Configure it with:

```dotenv
GRAMSLEUTH_HTTP_HOST=127.0.0.1
GRAMSLEUTH_HTTP_PORT=3000
GRAMSLEUTH_HTTP_MAX_BODY_BYTES=5242880
# GRAMSLEUTH_API_KEY=replace-with-a-long-random-secret
```

When `GRAMSLEUTH_API_KEY` is set, all `/api/v1/*` routes require
`Authorization: Bearer <key>`. Liveness and readiness remain public. The server
binds only to localhost by default and refuses a non-loopback bind without an
API key of at least 16 characters. It does not terminate TLS; use an
authenticated HTTPS reverse proxy before exposing it outside the machine.

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/health/live` | Process liveness |
| `GET` | `/health/ready` | Database readiness and selected provider |
| `GET` | `/api/v1/users/:id` | Permanent-ID lookup |
| `GET` | `/api/v1/users/by-username/:username` | Exact case-insensitive username lookup |
| `GET` | `/api/v1/users?namePrefix=...` | Case-insensitive name-prefix search |
| `GET` | `/api/v1/users/search?q=...` | Ranked username, permanent-ID, and name-prefix search |
| `GET` | `/api/v1/users/:id/following` | Current or historical outgoing relationships |
| `GET` | `/api/v1/users/:id/followers` | Current or historical incoming relationships |
| `GET` | `/api/v1/users/:id/changes` | Followers gained and lost since the previous subject snapshot |
| `GET` | `/api/v1/relationships/history` | Directed-pair relationship history |
| `GET` | `/api/v1/graph/all` | Every current user and active directed edge |
| `GET` | `/api/v1/import-state` | Current accepted-snapshot watermark for ordered producers |
| `POST` | `/api/v1/graph/combine` | Union, intersection, or difference |
| `POST` | `/api/v1/graph/view` | Set-operation users plus directed evidence edges |
| `POST` | `/api/v1/snapshots` | Validate and transactionally import a complete snapshot |

List routes accept `limit` and `offset`; relationship routes additionally accept
an optional millisecond `at` timestamp. History requires `followerId` and
`followedId`. Every response includes `X-Request-Id`. Errors use a consistent
JSON envelope with `code`, `message`, and `requestId`.

## Development commands

Run these commands from `backend/`:

```powershell
npm run typecheck   # Check TypeScript without emitting build files
npm run build       # Compile backend/src into backend/dist
npm test            # Compile and run all backend tests
npm run api:start   # Start the configured HTTP API
npm run db:init     # Create or initialize the configured database provider
npm run db:migrate  # Apply any pending numbered migrations
npm run db:import -- path\to\snapshot.json
npm run db:count-users
npm run db:backup:sqlite -- C:\path\to\new-backup.sqlite
npm run db:verify:sqlite -- C:\path\to\backup.sqlite
npm run db:transfer:postgresql  # Copy an existing SQLite DB to empty PostgreSQL
```

Run these commands from `frontend/`:

```powershell
npm run dev         # Start the local UI and API proxy
npm run typecheck   # Check strict frontend TypeScript
npm test            # Run parser and SQL-export unit tests
npm run build       # Produce the production frontend bundle
```

Current automated coverage includes:

- Numeric-ID rejection
- Incomplete-list rejection
- Conflicting duplicate rejection
- Order-independent canonical hashing
- First follow and follower creation
- Unfollow and direction-specific closure
- Exact replay handling
- Conflicting import-ID rollback
- Stale snapshot rejection
- Username transfer handling
- Audit and watermark updates
- Migration idempotency and applied-file checksum protection
- User lookup, case-insensitive username lookup, and name-prefix search
- Ranked username-prefix and permanent-ID-prefix search
- Incoming/outgoing direction correctness
- Deterministic bounded pagination with null usernames
- Current and as-of-time relationship queries
- Per-user follower changes between consecutive subject snapshots
- Unfollow and re-follow history
- Union, intersection, and difference operations
- Paginated graph-view evidence-edge responses
- Repository input and page-limit validation
- SQLite provider selection and async service compatibility
- PostgreSQL configuration validation and row mapping
- HTTP health/readiness and optional bearer authentication
- HTTP user, relationship, history, graph, and snapshot-import routes
- HTTP request IDs, error envelopes, pagination, and body-size rejection
- Guarded SQLite backup creation, integrity verification, and overwrite refusal

## Database notes

The SQLite source schema is
[`backend/database/schema.sql`](backend/database/schema.sql). It requires SQLite
3.37 or newer and JSON functions. PostgreSQL migrations live under
`backend/database/postgresql/migrations/`.

`PRAGMA foreign_keys = ON` is applied whenever the TypeScript connection factory
opens a connection. SQLite foreign-key enforcement is connection-local.

`npm run db:init` applies the migration directory for the selected provider and
is safe to rerun. SQLite migration files use individual `BEGIN IMMEDIATE`
transactions. PostgreSQL migrations use individual transactions plus a database
advisory lock. Both providers store a SHA-256 checksum for every applied file
and reject later modifications. Never edit an applied migration; add the next
numbered file to both providers when a logical schema change affects both.

`backend/database/schema.sql` remains the readable current SQLite-schema
reference. When a migration changes the final structure, update that reference
and the PostgreSQL equivalent in the same change.

Automated tests exercise SQLite end to end and validate PostgreSQL configuration,
service selection, query mapping, and TypeScript compilation. A live PostgreSQL
integration test still requires a real service URL and should be run before an
external deployment is declared production-ready.

Do not commit a working SQLite database. Snapshot inputs may contain sensitive
account and relationship data and should remain in ignored local data storage.

## Next implementation work

1. Validate the crawler against a real Redis 6.2+ service, then perform an
   authorized, count-limited Instagram smoke run with operator-owned sessions.
2. Run the full HTTP integration suite against a live PostgreSQL service.
3. Put the API behind an HTTPS reverse proxy and select the deployment's final
   authentication and authorization policy.
4. Add cross-origin configuration only when the frontend deployment origin is
   known.
5. Add rate limiting at the proxy or application boundary before remote use.
6. Establish managed PostgreSQL backup/restore and deployment-wide retention and
   disaster-recovery procedures; local SQLite backup and verification commands
   are implemented.
7. Profile the Sigma/Graphology frontend with representative complete graphs,
   tune the implemented ForceAtlas2 worker threshold, batch/yield/sync cadence and edge level
   of detail, and add browser end-to-end tests.
8. Add a validated nested set-expression AST endpoint if mixed or nested
   equations are required.
9. Move displayed-subgraph SQL generation to a canonical backend export route
   before treating it as a cross-provider archival format.

## Documentation maintenance

Update this README in the same change whenever any of the following changes:

- JSON fields, validation rules, or completeness semantics
- Database schema or migration requirements
- Import ordering, replay, or transaction behavior
- Setup steps, environment variables, or commands
- Repository structure or implemented feature status
- Test coverage or known limitations
