# Gramsleuth project handoff

**Handoff date:** July 26, 2026

**Backend version:** `0.1.0`
**Frontend version:** `0.1.0`
**Status:** Version 1 backend, HTTP API, snapshot producer, Redis-backed crawler,
the first usable Sigma/Graphology frontend slice, and split-service Docker
Compose orchestration are implemented. Live Docker, PostgreSQL, and Redis
deployment verification, an authorized crawler smoke run, large-graph browser
profiling, nested set expressions, and production deployment remain.

**Active development:** Redis-backed crawler milestones 0 through 8 are complete.
The crawler branch was merged into `main` through pull request #3 at merge commit
`5970938`. Its safety invariants, ordered import design, acceptance criteria, and
remaining live checks are maintained in
[`bot/crawler/plan.md`](bot/crawler/plan.md). The implementation is ready for a
controlled deployment trial, but must not be treated as production-accepted
until live Redis and authorized Instagram smoke validation pass.

The current branch is `codex/docker-compose`, published at commit `7f2ac16` and
based directly on the crawler merge in `origin/main`. It contains only the
containerization follow-up and is ready for a pull request targeting `main`.

Crawler Milestone 1 is complete: the web scraper now exposes an injectable,
transport-neutral collector, keeps one request session per client, supports
proxy/timeout/pacing/cancellation injection, and separates complete collection
from final snapshot identity assignment while preserving the standalone CLI.

Crawler Milestone 2 is complete at the offline-test boundary: validated and
redacted configuration, typed run/target states, thread-safe reference storage,
a Redis 6.2+ adapter with leased sorted-set queues, atomic target deduplication,
retry scheduling, expired-lease recovery, pause/resume/cancel operations, seed
parsing, and bounded depth discovery are implemented. No Redis server is
installed on the current workstation, so live Redis integration remains an
explicit later verification step; equivalent state semantics are covered by
offline concurrency tests.

Crawler Milestone 3 is complete: a leased worker now collects through an
injected transport, renews progress leases, records redacted structured events,
classifies bounded retries, disables only a challenged/expired bot session,
atomically stages complete internal bundles with SHA-256 verification, reuses a
durable artifact after worker loss, and shuts down without claiming new work.
The combined offline Python suite contains 23 passing tests.

Crawler Milestone 4 is complete: seed files are read without mutation, malformed
or username-like values are rejected, multi-root discoveries retain the lowest
depth, overlapping relationships enqueue once, recursion is bounded, cancelled
runs do not expand, and a strict per-run breadth-first barrier prevents faster
workers from crossing into a deeper layer while shallower work remains. Local
seed lists and crawler artifacts are ignored. The combined offline Python suite
contains 24 passing tests.

Crawler Milestone 5 is complete: the backend exposes an authenticated,
provider-neutral import-watermark query; one leased coordinator synchronizes
that watermark, assigns immutable monotonic snapshot identities, finalizes
version 1 files atomically, serializes imports, blocks later imports behind a
retry, accepts imported/replayed results, and expands recursion only after
backend success. Snapshot conflicts pause the affected run. The combined
offline Python suite contains 32 passing tests, and the crawler-to-real-HTTP-API
path passes against a disposable SQLite database.

Crawler Milestone 6 is complete: distributed bot-session leases prevent two
workers from using one authenticated account concurrently; multiple workers can
claim distinct same-depth targets; each runtime worker retains one web session;
page and target pacing support jitter; HTTP 429 responses trigger a long
circuit-breaker cooldown; and sticky proxy assignment, independent cooldown,
and credential-redacted status are implemented. The default Python suite now
runs 38 passing offline tests plus one explicitly enabled backend integration
test.

Crawler Milestone 7 is complete: the legacy entry point is replaced by a
command-and-control CLI and reusable application service for run creation,
status, pause/resume/cancel, failure inspection, confirmed retry, worker status,
worker startup, and importer startup. `bot/crawler/README.md` documents Redis,
credentials, startup order, recursion, commands, recovery, and troubleshooting.
The default Python suite runs 43 passing offline tests plus one opt-in backend
integration test.

Crawler Milestone 8 is complete at the code and local-integration boundary:
remote Redis/backend URLs require TLS, operational events are capped, metrics
cover runs, queues, retries, workers, imports, and artifacts, and cleanup is a
dry-run-first operation limited to successfully imported artifacts. Failure
injection covers coordination loss after durable staging, backend/importer
outages, disk errors, recovery, and path containment. The production Redis
adapter passes in-process Redis protocol tests. The default Python suite runs
53 passing tests with one opt-in integration test, and that integration test
passes separately against the real HTTP server and disposable SQLite.

Container orchestration is implemented on `codex/docker-compose` as a separate
follow-up based on the crawler merge in `main`. It builds dedicated frontend,
backend, and non-root crawler images; runs Redis, the ordered importer, and
profiled workers through Compose; keeps the API and Redis private; injects
backend auth through the same-origin Nginx proxy; persists
SQLite/Redis/crawler data; and offers an optional PostgreSQL override. Docker
Engine was unavailable on the implementation workstation, so image builds and
live Compose startup remain an explicit external validation step. Static
container-contract coverage raises the branch suite to 59 passing Python tests
plus one opt-in integration test.

## Executive summary

Gramsleuth now has a working TypeScript backend data layer for complete
Instagram follower/following snapshots. It can run with local SQLite or managed
PostgreSQL through one asynchronous service contract. The implementation
validates versioned JSON, imports both graph directions transactionally, retains
follow/unfollow history, prevents stale or duplicate imports, supports user and
relationship queries, performs graph set operations in SQL, and applies
checksummed migrations.

The Python scraper now collects both relationship directions, normalizes raw
Instagram users into the version 1 schema, preserves permanent IDs as strings,
certifies completeness only after terminal pagination, and atomically writes one
combined snapshot for the TypeScript importer. The Redis-backed crawler builds
on the same transport-neutral collector to coordinate bounded recursive runs,
durable staging, and ordered backend imports across supervised workers.

SQLite is the zero-configuration default. PostgreSQL is the external-hosting
option. A guarded command can copy an existing SQLite database into a new empty
PostgreSQL database without modifying the source.

The current local development database exists at
`backend/data/gramsleuth.sqlite`. It has migration `001_initial` applied and
contains no users, periods, or imported snapshots. It is ready for sample data.

The frontend now caches every current user and active directed edge for totals
and Show all, but opens in a Build-first state. The operator chooses a root user,
then progressively expands complete relationship directions through Sigma.js
and Graphology. It also supports force-directed movement, simple camera
controls, node selection, complete relationship-list loading, server-side set
operations, snapshot import, displayed-graph SQL export, and current-camera PNG
export.

## Completed work

### Project definition and documentation

- Reviewed and corrected `GRAMSLEUTH_PROJECT_BRIEF.md`.
- Defined the final SQLite model and equivalent managed PostgreSQL model.
- Replaced the legacy root README with a living operational and architectural
  guide.
- Added `usage.md` with setup, import, database selection, transfer, and
  troubleshooting instructions.
- Added `backend/README.md` as a backend quick-start that points to the root
  documentation.
- Added `backend/examples/snapshot.example.json`.
- Added `backend/.env.example`.

### Python snapshot producer

- Reworked `bot/scraper/` to produce one version 1 envelope containing the
  subject plus complete `following` and `followers` lists.
- Maps Instagram `pk` to digit-only string `id` and `full_name` to `name` while
  omitting fields not accepted by schema version 1.
- Fetches and normalizes the subject profile instead of saving only its
  username.
- Assigns one producer timestamp only after both directions finish and creates
  a stable import ID for the completed bundle.
- Keeps locally produced timestamps strictly increasing relative to snapshots
  already present in the selected output directory.
- Marks a direction complete only after reaching its terminal pagination page;
  malformed responses and repeated cursors fail without writing a snapshot.
- Adds request timeouts and atomically replaces a temporary output file with the
  completed JSON file.
- Uses browser-consistent web endpoints and derives `X-CSRFToken` from the
  configured `csrftoken` cookie for authenticated requests.
- Defaults output to `bot/scraper/data/` and accepts an optional output
  directory from the command line.
- Adds offline standard-library tests for ID preservation, record normalization,
  pagination completion, incomplete-list rejection, and final envelope output.
- Supplies the transport-neutral collector used by `bot/crawler/` while
  preserving the standalone producer CLI.

#### Web versus mobile API transport

The original scraper showed an intentional preference for Instagram's private
mobile API, but the implementation did not establish a complete mobile client
session. It used the `i.instagram.com` user-info endpoint with a hard-coded
Android user agent while supplying cookies copied from a desktop browser; its
relationship requests still used `www.instagram.com`. This hybrid context can
return HTTP 200 with an empty user object because changing the user agent alone
does not turn a browser session into a trusted mobile session.

The current implementation consistently uses the authenticated web transport:

- Browser user agent and full request cookie from `.env`
- `www.instagram.com` for both profile and relationship requests
- `X-CSRFToken` derived from the configured `csrftoken`
- Shared normalization and snapshot construction independent of transport

A future mobile implementation should be added as a separate transport rather
than mixed into the web client. The intended boundary is:

```text
Snapshot builder
    |-- WebCookieClient       current implementation
    `-- MobilePrivateClient   deferred implementation
```

`MobilePrivateClient` should create or restore a genuine, stable mobile session
that keeps its authorization data, Android/app user agent, device UUIDs, phone
and Android identifiers, cookies, and challenge state together. A maintained
private-API client such as `instagrapi` is preferable to hand-maintaining those
headers. Its saved session file must be treated as a credential and excluded
from version control.

For collection, the mobile client should expose the same normalized operations
as the web client: subject lookup, complete following pagination, and complete
followers pagination. `iter_user_following_v1(..., amount=0, page_size=200)` and
`iter_user_followers_v1(..., amount=0, page_size=200)` are candidate
`instagrapi` methods. Convert every returned `pk` with `str(pk)`, retain every
page, and set `complete: true` only after the iterator exhausts normally. The
existing version 1 snapshot builder should not depend on which transport
produced those normalized records.

### TypeScript backend foundation

- Initialized the backend as an ESM TypeScript project.
- Added strict TypeScript configuration.
- Added build, type-check, test, initialization, migration, import, and transfer
  commands.
- Added Node.js and PostgreSQL type definitions.
- Added `pg` for managed PostgreSQL connectivity and pooling.
- Kept generated `dist/`, `node_modules/`, `.env`, and SQLite files out of Git.

### Local SQLite provider

- Uses Node's built-in `node:sqlite` `DatabaseSync` API.
- Enables foreign keys and a five-second busy timeout on every connection.
- Stores the default database at `backend/data/gramsleuth.sqlite`.
- Provides read/write and read-only connection functions.
- Uses `BEGIN IMMEDIATE` for serialized snapshot imports.
- Uses a connection-local temporary ID table for authoritative relationship
  closure.

### Managed PostgreSQL provider

- Uses a bounded `pg` connection pool.
- Reads credentials from `DATABASE_URL`.
- Supports configurable pool size through `GRAMSLEUTH_DB_POOL_MAX`.
- Uses provider-specific migrations, queries, and importer SQL.
- Uses one checked-out client for each complete import transaction.
- Locks the singleton `import_lock` row with `FOR UPDATE` to serialize imports,
  including the first import before a watermark exists.
- Never logs the database connection URL.
- Lazily loads only the selected database implementation.

### SQLite backup and verification

- `db:backup:sqlite` creates a consistent `VACUUM INTO` snapshot through a
  temporary path, verifies integrity and foreign keys, and refuses to overwrite
  an existing destination.
- `db:verify:sqlite` opens a database read-only and reports integrity plus user,
  relationship-period, and snapshot-import counts.
- Restore remains an explicit offline procedure: stop all access, preserve the
  current database, verify the intended backup, replace only the configured
  database file, and verify again before restart.

### Provider-neutral service boundary

The application-facing database API is asynchronous regardless of provider.
`DataService` exposes:

- `users`
- `relationships`
- `graph`
- `migrate()`
- `getImportState()`
- `importSnapshot()`
- `close()`

The HTTP API depends on this contract, not on `DatabaseSync`, `Pool`, or
provider-specific repositories.

### HTTP API

- Uses Node's built-in HTTP server without adding a framework dependency.
- Applies migrations and constructs one `DataService` before listening.
- Binds to `127.0.0.1:3000` by default with configurable host and port.
- Exposes public liveness and database-readiness routes.
- Exposes version 1 user ID/username lookup, ranked username/ID/name-prefix search, current and
  historical following/follower queries, directed-pair history, graph set
  operations, per-user follower changes between consecutive subject snapshots,
  and transactional snapshot import routes.
- Adds authenticated `/api/v1/import-state` for crawler watermark
  synchronization without exposing database configuration.
- Adds `/api/v1/graph/view`, which returns paginated set-operation users and the
  canonical current directed edges connecting those users to the subjects.
- Adds `/api/v1/graph/all`, which intentionally returns every current user and
  active directed edge for the frontend's cached totals and Show all state.
- Supports bounded `limit`/`offset` pagination and optional historical `at`
  timestamps.
- Enforces JSON content types and a configurable request-body limit.
- Returns consistent JSON errors and an `X-Request-Id` on every response.
- Emits structured one-line JSON request and lifecycle logs without request
  bodies or authorization values.
- Supports optional bearer authentication through `GRAMSLEUTH_API_KEY`; health
  routes remain public.
- Refuses non-loopback binding without an API key of at least 16 characters.
- Closes the HTTP listener and data service during `SIGINT`/`SIGTERM` shutdown,
  with a bounded forced-connection close.

### Sigma/Graphology frontend

- Initializes a strict Vite, React, and TypeScript frontend under `frontend/`.
- Uses permanent Instagram ID strings as Graphology node keys. Sigma.js renders
  one-way relationships as arrows and reciprocal pairs as one mutual line.
- Uses a two-tier layout controller: exact animation-frame conditional repulsion
  and edge attraction through 180 visible nodes, then a controlled ForceAtlas2
  worker with Barnes-Hut optimization for larger views. Both
  tiers support adjustable 0–300 dispersion and 0–200 attraction, pause/resume, motion-based
  settlement, and a five-second safety stop. The large tier runs multiple
  ForceAtlas2 iterations before publishing one packed position result, then
  briefly yields between batches. Progressive construction retains the same
  controller and rebuilds compact worker matrices only every 120 added nodes.
  Reciprocal relationships retain both directed records for filtering and
  export, but share one rendered mutual line and one weighted physics spring.
- The exact tier caches its indexed topology until node or edge counts change
  and reuses packed typed buffers for positions, velocities, forces, edges, and
  connected-pair flags. This removes per-frame map construction and nested
  Graphology coordinate lookups from the quadratic force loop.
- Worker-to-renderer position sync uses reusable packed position buffers and an
  adaptive 80–400 ms cadence based on graph size and recent movement, followed
  by an immediate final sync when the layout stops or is replaced.
- Barnes-Hut accuracy is size-aware: its theta rises from 0.5 to 1 as graphs
  grow, and collision-size adjustment is disabled above 2,500 nodes. At roughly
  3,000 nodes, four iterations are computed per publication with a 32 ms yield,
  reducing worker messages and preventing physics from monopolizing a CPU core.
- Reveals nodes sequentially at 24 ms intervals. Traversal starts from the
  selected user or alphabetically first user, follows connected neighbors, and
  places unrelated components progressively farther away.
- The exact layout repels only pairs without a displayed connection. Connected
  pairs instead receive an adjustable one-way attraction force and no short-range
  spring repulsion, keeping related users together while unrelated users spread.
  Large views approximate the same behavior by mapping Attraction to ForceAtlas2
  edge weight while Barnes-Hut handles scalable repulsion in its worker.
- Renders both arrow and zoomed-out simplified edges with thickness-aware,
  antialiased triangle shaders. The former raw WebGL line fallback ignored the
  Line thickness setting and produced hard pixel stair-steps.
- Disables Sigma's automatic extent rescaling so graph footprint grows with
  node count on a pannable coordinate plane. Fit computes the displayed bounds.
- Supports click selection, Shift+click reciprocal-group union,
  Ctrl+click reciprocal-group intersection, mouse-wheel zoom,
  keyboard `+`/`-` zoom, Backspace Fit, standard left-drag stage panning,
  Escape deselection, and Ctrl+A selection of every displayed Subject while the
  search dialog is closed. Double-click zoom is disabled. Middle-button drag
  moves an individual node, temporarily stopping and then resuming an active
  layout; ordinary left-drag still pans and right-click remains browser-owned.
  The old on-canvas `+`, `-`, and Fit controls were removed.
- Highlights incoming and outgoing edges around every selected node and dims
  unrelated graph elements through Sigma reducers. Graph username labels render
  in black. Direct-neighbor and reciprocal-group usernames use the same
  zoom-sensitive label threshold, adjustable through Username Tolerance. Sigma's
  label density is raised so every eligible node is considered rather than
  arbitrarily omitted. Every
  rendered username receives a persistent white backing capsule for contrast.
- Opens or updates a right-side user inspector with username, name, and permanent
  ID in one identity box, bottom-anchored observation timestamps, and
  Followers/Following lists that automatically consume every backend page. Tab
  toggles the panel; the old close button was removed. With no selection, the
  panel exposes Layout, all three renderer modes, Interconnection Strength,
  Regular View reciprocal coloring, and Depth of Recursion (default 1).
  With a selected user, Changes lists all followers gained or lost between the
  latest two follower-capable snapshots for that subject. Following, Followers,
  and Changes each provide client-side username/name/Instagram-ID filtering over
  their complete loaded list.
- Opens a Rofi-like command palette with Space without stealing input/button
  behavior. Plain search ranks exact and prefix username, permanent ID, and
  name matches. Its text is left-aligned; Up/Down moves through results and Enter
  selects the active row.
  Up to ten successful user choices remain as session-only username or ID
  shortcuts. Choosing one immediately focuses that user instead of copying its
  text into the input. Set equations remain directly executable history items,
  and all history clears on refresh. Equation examples are clickable input
  presets in both Search and the landing-page root chooser, and either palette
  can execute the loaded equation.
- Keeps Followers, Following, and Mutual controls in the header as
  relationship-layer toggles immediately left of Clear. They operate across the
  complete multi-node selection, or all displayed nodes when no selection is
  present. Following is `subject -> followed user`; Followers is
  `follower -> subject`; Mutual displays only pairs whose two directed edges are
  both present, closes the visible mutual neighborhood over reciprocal edges so
  triangles form, and disables Followers/Following for the same scope. They use the cached complete graph, preserve one-way directed
  evidence outside Mutual mode, and remove orphaned relationship nodes when
  collapsed. Followers use the mint incoming marker, Following uses amber, and
  Mutual uses blue.
- Renders explicitly selected users owning an active Followers, Following, or
  Mutual layer in yellow as Subjects. All-node fallback operations no longer
  promote every generated neighbor.
- Adds interconnections among displayed nodes by default with Regular view, Only
  interconnections, and No interconnections modes. Connected Selections are
  maximal fully reciprocal groups. Interconnection Strength defaults to 3 and
  filters for cliques of at least that size, so 4, 5, and higher isolate stronger
  groups. Each selection receives a deterministic palette color; overlapping
  selections may share users. Clicking a user highlights every qualifying group
  containing that user and neutralizes other group colors. Shift+click
  highlights the union of groups containing any selected node; Ctrl+click
  highlights only groups containing every selected node. Every edge in a
  matching shared group is colored, including contextual edges between its
  other members; ordinary reciprocal edges incident to a selected node remain
  neutral when outside that intersection. Mode changes retain the Graphology data, reflow
  against only the nodes and edges visible in the chosen mode, and cache settled
  positions so returning to a previous mode is immediate.
  Regular View can color all reciprocal groups. A selected user's Reciprocal
  Groups disclosure lists every group it belongs to and independently toggles
  that group's edges between colored and plain rendering. A group can be given a
  session name keyed by its canonical member-set ID, so every member shows the
  same name. The compact main row remains a color toggle and has a separate
  details dropdown for color toggle, Hamiltonian-cycle Outline mode, custom
  color, rename, username/name/ID member search, and a selectable member list.
  Names, colors, and outlines participate in graph undo.
- Moves the Subject, Result, Connected Selection, and `→ Follows` key into the
  centered footer, with matching colored dots for the three node roles. The
  footer shortcut text includes middle-drag movement, Shift+click union, Ctrl+click intersection, Ctrl+A Subject
  selection, Tab panel toggle, and `Ctrl+Z` undo; the
  former floating shortcut boxes and graph legend were removed.
- Reconciles Graphology incrementally on graph-view changes. Existing nodes keep
  their positions; removed layers drop only affected edges/orphaned nodes, and
  newly expanded nodes retain progressive one-at-a-time construction.
- Empty-view transitions used by Clear and Build stop the active layout first,
  then issue one aggregate Graphology clear event. This avoids Sigma reindexing
  after every removed node or edge when a large graph is discarded.
- Starts with an empty visible graph and a Build action beside Show all. Build
  clears the current display before it opens the centered chooser, selects a
  root by username, permanent ID, or name,
  and progressively adds the root plus its network to the configured recursion
  depth. Generated neighbors remain normal nodes unless they themselves own an
  active relationship layer. Clicking
  later nodes supports inspection and additional directional expansion.
- Groups Build and Import snapshot after the Gramsleuth title. Show all sits
  directly left of the 25%-wider centered search, with Pause, Re-run, and Reset
  directly right. The
  relationship-layer toolbar sits left of Clear, while Clear, Clean, and Save
  image align to the right side of the header. Clear is
  an undoable display reset; Clean creates a renderer-only view containing the
  selection plus all reciprocal groups that contain selected nodes. Clean can
  be applied recursively to its current subset, and selecting another group
  while active narrows the analysis. Empty-canvas clicks preserve the selection
  and Clean state. Its visible
  bounds drive Fit and center. SQL export support remains in the
  codebase without a header button. The inspector can be fully closed, returns its
  width to the graph, and reopens on user selection. The canvas uses a clean
  gradient background without the former grid pattern.
- Normalizes every view by permanent ID and directed endpoint pair before
  rendering, preventing a chosen root or search result from appearing twice.
- Reports the progressively rendered node count and its percentage of the
  complete cached network in the lower-left status bar. The layout status also
  reports what percentage of the current view has reached Sigma/Graphology.
- Supports `Ctrl+Z`/`Cmd+Z` graph-view undo for searches, selections, reciprocal
  colors, nested Clean scopes, renderer options, expansions, layer toggles, and
  full pre-drag node-position snapshots. A position restore stops the active
  physics pass so it is not immediately overwritten.
  It prevents browser navigation while preserving native text undo and never rolling back snapshot
  database imports.
- Supports same-direction set equations with one operator: union (`|`),
  intersection (`&`), or ordered difference (`-`). Execution remains in SQL,
  and the client retrieves every paginated result and evidence edge.
- Uses `/api/v1/graph/view` so displayed set results include only true current
  evidence edges instead of inferred or fabricated edges, then prunes operands
  that participate in neither a result nor a retained evidence edge.
- Previews local version 1 JSON files and requires explicit confirmation before
  calling the transactional snapshot-import endpoint.
- Exports the current displayed subset into standalone namespaced SQLite tables
  and exports the current Sigma camera view as PNG.
- Exports complete selected-user Followers or Following lists as tab-separated
  `.txt` files beside each inspector's Add all action.
- Uses the Vite development proxy for same-origin-style local API access.

### JSON validation and normalization

The importer accepts schema version 1 bundles containing:

- One subject user
- One complete following list
- One complete followers list
- Stable `importId`
- Global millisecond `snapshotAt`

Validation includes:

- Digit-only Instagram IDs represented exclusively as JSON strings
- Required but nullable `username` and `name`
- Literal `complete: true` for both relationship directions
- Safe nonnegative timestamps
- Unknown-field rejection
- Self-relationship rejection
- Exact duplicate normalization
- Conflicting duplicate rejection
- Case-insensitive username ownership validation
- Deterministic relationship-list ordering
- Canonical SHA-256 payload hashing

### Transactional snapshot ingestion

Both providers implement the same logical transaction:

1. Validate and normalize the complete input before opening the transaction.
2. Compute the canonical payload hash.
3. Serialize imports.
4. Detect an exact replay or conflicting `importId` reuse.
5. Reject a new timestamp at or below the global watermark.
6. Reconcile username ownership by permanent Instagram ID.
7. Upsert the subject and listed users.
8. Refresh or create outgoing edges.
9. End outgoing edges missing from the complete following list.
10. Refresh or create incoming edges.
11. End incoming edges missing from the complete followers list.
12. Record the import audit row.
13. Advance the global watermark.
14. Commit everything or roll everything back.

An exact replay returns `status: "replayed"` without changing the database.

### User queries

- Permanent-ID lookup
- Exact case-insensitive username lookup
- Ranked case-insensitive username/name-prefix and permanent-ID-prefix search
- Consistent user mapping across SQLite and PostgreSQL
- Safe conversion of PostgreSQL `BIGINT` strings into JavaScript numbers

### Relationship queries

- Current following
- Current followers
- Following at a historical timestamp
- Followers at a historical timestamp
- Directed relationship-period history
- Stable ordering with null usernames
- Bounded offset pagination with `hasMore`

Historical periods use half-open semantics:

```text
first_seen_at <= t AND (ended_at IS NULL OR ended_at > t)
```

### Graph set operations

- Union
- Intersection
- Difference
- Incoming or outgoing directions
- SQL execution instead of loading full graphs into TypeScript
- Maximum of 20 unique subjects per request

Union accepts one or more subjects. Intersection and difference require at
least two. Difference evaluates the first subject against every later subject.

### Pagination

- Default page size: 50
- Maximum page size: 200
- Nonnegative offset
- One extra row requested to determine `hasMore`
- Deterministic secondary ordering by permanent ID

### Migrations

SQLite migrations:

```text
backend/database/migrations/
```

PostgreSQL migrations:

```text
backend/database/postgresql/migrations/
```

Migration behavior:

- `NNN_name.sql` filenames
- Numeric order enforcement
- Duplicate-number rejection
- Missing applied-file rejection
- Applied migrations must form a prefix
- Per-file SHA-256 checksums
- Edited applied-file rejection
- Provider-specific transaction and locking behavior
- Idempotent reruns

Never edit an applied migration. Add the next numbered migration for each
provider affected by a logical schema change. Update the readable SQLite
`schema.sql` reference and the project brief in the same change.

### SQLite-to-PostgreSQL transfer

`npm run db:transfer:postgresql`:

- Opens SQLite read-only
- Checks SQLite foreign-key integrity
- Applies PostgreSQL migrations
- Locks PostgreSQL imports during transfer
- Refuses to merge into or overwrite a nonempty target
- Copies users in batches
- Copies relationship periods while preserving `period_id`
- Copies snapshot audit records
- Copies the global watermark
- Resets the PostgreSQL identity sequence
- Uses one PostgreSQL transaction
- Leaves the SQLite source unchanged

The tool is intentionally one-way and guarded. There is no automatic
PostgreSQL-to-SQLite merge or dual-write mode.

## Core design decisions

### Permanent identity

Instagram's numeric-looking ID is the permanent user identity. It remains a
digit-only `string` in JSON and TypeScript and `TEXT` in both databases. It must
never pass through JavaScript `number`.

### Directed edges

`A -> B` means A follows B. Incoming and outgoing relationships are two views
of one stored edge, not separate edges.

### Complete snapshots are authoritative

A list may claim `complete: true` only after collection reaches and retains the
terminal pagination page. Missing IDs in a complete list close relationships.
A complete empty list closes every applicable active relationship.

There is no authoritative partial-import path in version 1.

### Both directions in one bundle

Version 1 requires complete `following` and `followers` lists in one bundle and
records the audit direction as `both`.

### Globally ordered snapshots

New snapshots must have `snapshotAt` strictly greater than the database's global
watermark. This deliberately favors simple, correct relationship history over
accepting delayed or out-of-order files. Two new bundles cannot share the same
millisecond timestamp.

### Relationship-period history

One `follow_periods` row represents one uninterrupted period. Active periods use
`ended_at = NULL`. Re-following after an ended period creates a new row rather
than reopening the old row.

### Mutable usernames

Usernames are case-insensitively unique in current state but are not identity.
Incoming username transfers are reconciled in two phases so swaps and ownership
changes do not violate the unique index midway through an import.

### One authoritative provider per deployment

SQLite and PostgreSQL are alternatives, not replicas. A deployment must select
one source of truth. There is no dual-write or automatic synchronization mode.

### Provider-specific SQL behind a shared contract

The implementations deliberately use database-native features:

- SQLite `STRICT`, partial indexes, `BEGIN IMMEDIATE`, and temporary tables
- PostgreSQL `JSONB`, expression indexes, partial indexes, pooled clients,
  advisory migration locks, row locking, and array membership

The shared abstraction sits above repositories and imports rather than forcing
the SQL dialects into a lowest-common-denominator query layer.

### Database-driven graph operations

Large graph sets remain in SQL. TypeScript `Set` operations are reserved for
already-loaded bounded results.

## Schema overview

Shared logical tables:

| Table | Purpose |
|---|---|
| `users` | Current user identity and mutable profile state |
| `follow_periods` | Current and historical directed relationships |
| `snapshot_imports` | Import audit, replay identity, payload hash, and timestamp |
| `import_state` | Global accepted-snapshot watermark |
| `schema_migrations` | Applied migration versions and checksums |

PostgreSQL additionally has `import_lock` to serialize first and subsequent
imports. SQLite obtains equivalent serialization from `BEGIN IMMEDIATE`.

Important indexes:

- Case-insensitive unique current username
- Name-prefix search
- Unique active directed edge
- Current incoming lookup
- Outgoing pair/history lookup
- Incoming history lookup
- Unique snapshot timestamp

## Expected JSON contract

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

Direction mapping:

```text
following.users: subject -> listed user
followers.users: listed user -> subject
```

See `README.md`, `usage.md`, and
`backend/examples/snapshot.example.json` for the complete contract.

## Environment configuration

The actual environment file belongs at `backend/.env`. The committed
`backend/.env.example` is only a template.

Local SQLite:

```dotenv
GRAMSLEUTH_DATABASE_PROVIDER=sqlite
# GRAMSLEUTH_DATABASE_PATH=C:\path\to\gramsleuth.sqlite
```

Managed PostgreSQL:

```dotenv
GRAMSLEUTH_DATABASE_PROVIDER=postgresql
DATABASE_URL=postgresql://user:password@host:5432/database?sslmode=require
GRAMSLEUTH_DB_POOL_MAX=10
```

Optional transfer source:

```dotenv
GRAMSLEUTH_SOURCE_SQLITE_PATH=C:\path\to\gramsleuth.sqlite
```

HTTP API:

```dotenv
GRAMSLEUTH_HTTP_HOST=127.0.0.1
GRAMSLEUTH_HTTP_PORT=3000
GRAMSLEUTH_HTTP_MAX_BODY_BYTES=5242880
# GRAMSLEUTH_API_KEY=replace-with-a-long-random-secret
```

Use the TLS parameters supplied by the selected database host. The application
does not disable certificate verification automatically. Never commit `.env`.

## Commands

Run from `backend/`:

```powershell
npm install
npm run typecheck
npm run build
npm test
npm run api:start
npm run db:init
npm run db:migrate
npm run db:import -- path\to\snapshot.json
npm run db:count-users
npm run db:backup:sqlite -- C:\path\to\new-backup.sqlite
npm run db:verify:sqlite -- C:\path\to\backup.sqlite
npm run db:transfer:postgresql
```

The API and database commands load `backend/.env` when it exists. Without
`.env`, they default to local SQLite and the API binds to localhost without
bearer authentication.

Run from `frontend/` after starting the backend API:

```powershell
npm install
npm run typecheck
npm test
npm run build
npm run dev
```

The frontend development URL is `http://127.0.0.1:5173`; `/api` and `/health`
are proxied to the backend at `http://127.0.0.1:3000`.

Run the Python snapshot producer from the repository root after installing
`requirments.txt` into the local environment:

```powershell
.\venv\Scripts\python.exe -m bot.scraper <user_id> [output_directory]
```

Omitting `output_directory` writes completed snapshots to
`bot/scraper/data/`. The producer requires valid Instagram cookies and should
be exercised cautiously because it uses Instagram's private web endpoints.

On the current Windows workstation, the user-level `npm` launcher was broken
during setup. The installation under `C:\Program Files\nodejs\npm.cmd` works and
can be invoked explicitly if the normal `npm` command fails.

## Important file map

| Path | Responsibility |
|---|---|
| `GRAMSLEUTH_PROJECT_BRIEF.md` | Detailed backend requirements and schema |
| `README.md` | Living architecture and operational guide |
| `usage.md` | Start-to-finish usage instructions |
| `backend/database/schema.sql` | Readable current SQLite schema |
| `backend/database/migrations/` | SQLite migrations |
| `backend/database/postgresql/migrations/` | PostgreSQL migrations |
| `backend/src/database/config.ts` | Provider environment configuration |
| `backend/src/database/connection.ts` | SQLite connections |
| `backend/src/database/postgresql.ts` | PostgreSQL pool |
| `backend/src/database/migrations.ts` | SQLite migration runner |
| `backend/src/database/postgres-migrations.ts` | PostgreSQL migration runner |
| `backend/src/database/count-users.ts` | Read-only provider-aware user count command |
| `backend/src/database/sqlite-backup.ts` | Guarded SQLite backup creation and verification |
| `backend/src/database/verify-sqlite.ts` | Read-only SQLite verification command |
| `backend/src/database/transfer-sqlite-to-postgres.ts` | Guarded data transfer |
| `backend/src/domain/` | Snapshot and graph domain types |
| `backend/src/import/snapshot-validator.ts` | Version 1 validation and hashing |
| `backend/src/import/snapshot-importer.ts` | SQLite transactional importer |
| `backend/src/import/postgres-snapshot-importer.ts` | PostgreSQL importer |
| `backend/src/http/config.ts` | HTTP host, port, body-limit, and authentication configuration |
| `backend/src/http/api-server.ts` | Routes, validation, errors, request IDs, and logging |
| `backend/src/http/server.ts` | API startup, migrations, and graceful shutdown |
| `backend/src/repositories/` | Provider-specific queries |
| `backend/src/services/data-service.ts` | Provider-neutral service contract |
| `backend/src/services/create-data-service.ts` | Lazy provider selection |
| `backend/src/tests/` | Automated tests |
| `backend/examples/snapshot.example.json` | Example valid input |
| `backend/.env.example` | Safe configuration template |
| `frontend/Plan.md` | Detailed frontend architecture and implementation plan |
| `frontend/src/App.tsx` | Application shell, search, import/export, and view state |
| `frontend/src/GraphCanvas.tsx` | Sigma renderer, progressive Graphology construction, force layout, selection, and camera controls |
| `frontend/src/UserInspector.tsx` | User details, complete paginated relationships, layout controls, and follower changes |
| `frontend/src/search.ts` | Version 1 set-equation parser and subject resolution |
| `frontend/src/exportSql.ts` | Displayed-subgraph standalone SQLite export |
| `frontend/src/styles.css` | Responsive application visual system |
| `bot/scraper/fetch.py` | Instagram pagination and version 1 user normalization |
| `bot/scraper/scrape.py` | Complete snapshot construction and atomic output |
| `bot/scraper/__main__.py` | Snapshot producer command-line entry point |
| `bot/tests/test_scraper.py` | Offline Python producer tests |
| `bot/crawler/` | Redis-backed recursive crawler, ordered importer, CLI, service, and operator guide |
| `compose.yaml` | Default frontend, backend, Redis, importer, worker, and CLI service topology |
| `compose.postgres.yaml` | Optional PostgreSQL service and backend override |
| `compose.workers.example.yaml` | Example additional worker with separate bot credentials |
| `docker.env.example` | Safe Compose environment template |
| `docker/README.md` | Container startup, profiles, persistence, backup, and operational guidance |

## Verification completed

The final local verification passed all 14 automated backend tests:

- Provider configuration validation
- Async SQLite service contract
- Lazy PostgreSQL service selection
- PostgreSQL network `BIGINT` row mapping
- Migration idempotency
- Applied migration checksum protection
- User, direction, history, pagination, and graph repository behavior
- Numeric-ID rejection
- Incomplete-list rejection
- Agreeing duplicate normalization
- Conflicting identity rejection
- Canonical order-independent hashing
- First follow, unfollow, re-follow, replay, stale input, rollback, and username
  transfer behavior
- HTTP health/readiness, authentication, user/search, relationship/history,
  follower changes, graph, graph-view evidence edges, snapshot import, request ID, logging, and
  body-limit behavior

Additional checks completed:

- All 9 offline Python scraper tests pass.
- The complete default Python suite passes 59 tests, with the real-backend
  integration test skipped unless explicitly enabled.
- Static Compose topology, Dockerfile security, Nginx proxy, and crawler
  container-configuration contract checks pass without requiring Docker Engine.
- The production Redis store passes in-process protocol tests covering leases,
  events, metrics, and bot-session locking through `fakeredis`.
- The opt-in crawler integration starts the real backend HTTP server, imports a
  staged snapshot into disposable SQLite, and passes.
- Four concurrent mocked crawler workers complete a recursive run without
  duplicate active targets or partial artifacts; the Windows staging race test
  also passes repeatedly.
- The Python scraper package compiles successfully under Python 3.13.1.
- The scraper CLI usage path runs from the repository root.
- Authenticated, count-limited live probes of the user-info and relationship
  endpoints return the expected profile fields, users, and pagination cursor.
- The backend's 14 tests pass after the producer, real-data regression, and HTTP
  API changes.
- A complete live snapshot imported successfully into a disposable SQLite
  database and replayed as an idempotent no-op.
- That snapshot produced 207 unique users and 374 active directed edges: 204
  outgoing and 170 incoming for the subject. Its 205 raw following records
  contained one agreeing duplicate ID, which validation normalized correctly.
- Strict TypeScript compilation succeeds.
- Local `db:init` succeeds and is idempotent.
- SQLite schema matches the project brief.
- Local documentation links and Markdown code fences are valid.
- The current SQLite database records `001_initial` with a 64-character
  checksum.
- The guarded SQLite backup command completed against the current development
  database and the resulting copy passed integrity, foreign-key, and row-count
  verification.
- Frontend strict TypeScript checking passes.
- Frontend production bundling succeeds with Vite 8.
- All 46 frontend unit tests pass for complete paginated relationship/set
  reads, ordered progressive graph construction, force-layout initialization,
  set-view pruning, set-equation
  parsing, arrow-key result navigation, relationship-layer collapse, graph-view
  normalization, relationship direction, reciprocal clique analysis,
  union/intersection selection operators, mutual-neighborhood closure, displayed
  interconnections, mutual-only layers, recursive-build depth, explicit Subject
  promotion, and generated-node
  roles, indexed connected-pair repulsion, incremental topology deltas, adaptive
  worker sync cadence and publication batching, reciprocal rendered/physics-edge
  collapse, atomic large-graph clearing, edge-layer preservation,
  large string ID preservation, inspector username/name/ID filtering,
  deterministic Hamiltonian group outlines, and SQL text escaping.

## Known limitations and deferred validation

- No live PostgreSQL service URL was available. PostgreSQL configuration,
  compilation, provider selection, row mapping, migrations, queries, and
  importer structure are implemented, but a real end-to-end PostgreSQL test is
  still required before production use.
- The Python scraper's version 1 output is verified with mocked responses,
  authenticated endpoint probes, and one complete live snapshot imported into
  disposable SQLite.
- Instagram's private endpoints and response fields are not stable public API
  contracts; authentication expiry, rate limits, challenges, and upstream
  response changes still require live operational validation.
- A true private-mobile transport is not implemented. The current producer uses
  the web transport deliberately; do not reintroduce a mobile endpoint with only
  a browser cookie or a spoofed mobile user agent.
- The Redis-backed crawler is implemented and locally tested, but a real Redis
  6.2+ deployment and an authorized, count-limited Instagram smoke run remain
  required before production acceptance.
- Real sample data has been imported successfully, but index performance has not
  been profiled at larger graph sizes.
- The HTTP server does not terminate TLS, configure cross-origin access, or
  enforce rate limits. It binds to localhost by default and requires an HTTPS
  reverse proxy plus a deployment security policy before remote exposure.
- The frontend has not yet been visually exercised against a populated
  persistent database in the browser. Large-graph thresholds, touch behavior,
  progressive-build speed, PNG output, and force presets need live UI validation.
- The complete-graph response and client render are intentionally uncapped per
  the current product requirement. Dense or very large databases can therefore
  consume substantial browser memory and layout CPU; optimize rendering without
  silently dropping users or edges.
- Version 1 set equations accept only one relationship direction and one
  operator per equation. Parentheses, mixed operators, and nested AST execution
  remain deferred.
- The non-container frontend development server assumes a local API without
  `GRAMSLEUTH_API_KEY`. The Compose deployment supplies a same-origin Nginx
  proxy that injects the key server-side; other deployments need an equivalent
  authentication boundary and must not embed a key in browser assets.
- SQL export is generated from the already loaded displayed subset. It uses
  standalone namespaced tables and is not a canonical database backup or a
  complete relationship-history export.
- The exact layout still has quadratic work per frame, but is limited to at most
  180 visible nodes. Larger views use a controlled Barnes-Hut ForceAtlas2 worker,
  whose recursive spatial grouping approximates distant forces off the rendering
  thread. The 180-node cutoff, 120-node topology batch, size-aware Barnes-Hut
  accuracy, batched publication/yield cadence, and adaptive 80–400 ms renderer
  sync still need profiling against representative snapshots.
- Sigma already renders nodes and edges through WebGL. Camera movement hides
  labels and edges, and zoomed-out views replace arrow programs with the cheaper
  antialiased rectangle program until the camera returns to a detailed zoom level.
- Snapshot preview performs only safe local summarization; authoritative
  validation occurs on confirmed import. A non-mutating server preflight route
  is still deferred.
- There is no partial/non-authoritative observation importer.
- There is no dual-write replication or PostgreSQL-to-SQLite transfer command.
- SQLite has guarded backup and verification commands, but restore remains a
  deliberate offline procedure. Managed PostgreSQL backup, retention, and
  deployment-wide disaster recovery remain operational responsibilities.
- Offset pagination is deterministically ordered, but inserts or profile changes
  between page requests can still shift later offsets. Cursor pagination can be
  added if real usage requires it.
- Node 22 labels `node:sqlite` experimental; the warning is expected in local
  commands and tests.
- The global watermark intentionally rejects otherwise valid delayed snapshots.
- Metadata is not currently accepted in version 1 snapshot user records.

## Recommended next work

### Container pull request and deployment validation

1. Open a pull request from `codex/docker-compose` into `main`; the published
   branch is already rebased onto the crawler merge and its diff contains only
   the containerization commit.
2. On a machine with Docker Engine and the Compose plugin, copy
   `docker.env.example` to `.env`, replace every secret, and validate the fully
   rendered Compose configuration.
3. Build the frontend, backend, and crawler images without using cached layers.
4. Start the default SQLite stack and confirm frontend health, authenticated
   same-origin API access, Redis persistence, importer readiness, and orderly
   shutdown/restart behavior.
5. Exercise the opt-in worker with authorized, count-limited Instagram
   credentials; do not scale a worker configuration that reuses one bot
   account.
6. Verify SQLite and crawler-artifact backup/restore procedures, then repeat the
   deployment checks with the PostgreSQL override.

### Before external PostgreSQL production use

1. Select the managed PostgreSQL provider.
2. Create a disposable test database.
3. Run `npm run db:init` against it.
4. Import representative snapshot sequences.
5. Run user, relationship, history, graph, replay, stale-input, and username
   transfer parity checks against SQLite.
6. Exercise concurrent imports and confirm serialization.
7. Test the SQLite-to-PostgreSQL transfer with a backed-up realistic database.
8. Establish provider-specific backup and restore procedures.

### API production follow-up

1. Run the HTTP integration suite against a live PostgreSQL service.
2. Select the final authentication/authorization policy for the deployment.
3. Put the server behind an HTTPS reverse proxy and configure request rate and
   concurrency limits.
4. Add cross-origin configuration when the frontend origin and hosting model are
   known.
5. Add deployment-level log collection, metrics, alerts, and uptime checks.
6. Load-test representative search, relationship, graph, and import requests.

### Current sample-data follow-up

1. Import the verified snapshot into the persistent development SQLite database
   when it should become part of local application state.
2. Compare the 204 normalized outgoing and 170 incoming relationships with the
   source account; the raw following list contained one agreeing duplicate.
3. Collect a later snapshot and verify unchanged edges, new relationships,
   ended relationships, and replay behavior against realistic data.
4. Exercise authentication expiry, rate-limit, malformed-response, and
   interrupted-pagination behavior.
5. Inspect query plans and tune indexes using larger realistic graph sizes.
6. Promote frequently searched metadata into typed columns through new
   migrations if needed.

### Optional mobile API transport

1. Introduce a small collector interface shared by the snapshot builder rather
   than branching on transport inside JSON construction.
2. Keep the current web-cookie implementation as `WebCookieClient` and as a
   working fallback.
3. Add `MobilePrivateClient` using a maintained private-API library.
4. Bootstrap authentication once, then persist and reuse one stable mobile
   device/session profile instead of logging in from scratch on every run.
5. Store the mobile session below an ignored credential/data path and never log
   authorization data, cookies, passwords, or challenge codes.
6. Implement subject, followers, and following methods that return only
   normalized `{id, username, name}` records.
7. Treat normal iterator exhaustion as the only successful completeness signal;
   any challenge, authentication failure, repeated cursor, or interrupted page
   must prevent snapshot output.
8. Run the same producer contract tests against both transports, then compare a
   small account's web and mobile snapshots before selecting a default.

### Frontend

1. Start the backend and frontend against a populated development database and
   manually verify search, progressive construction, node selection, left-drag
   pan, wheel/button zoom, inspector,
   import, SQL export, and PNG export.
2. Add Playwright coverage for the accepted interaction flows after live UI
   behavior is confirmed.
3. Profile realistic complete graphs and tune the implemented hybrid-layout
   threshold, incremental topology batch, adaptive position-sync cadence, and
   zoomed-out edge level of detail without hiding users or active relationships at rest.
4. Add a non-mutating snapshot-validation endpoint before expanding import UX.
5. Move SQL export to a canonical backend route if it becomes an archival or
   cross-provider interchange feature.
6. Add a validated nested set-expression AST and SQL compiler when mixed or
   nested equations are required.
7. Design the production same-origin HTTPS and authentication deployment.

## Handoff acceptance statement

The version 1 database, import, query, and HTTP API layers can be treated as
complete for local development. The initial version 1 frontend is functional,
strictly typed, unit-tested, and production-buildable, but still needs live
browser verification and performance profiling before UI acceptance. The Python
snapshot producer has completed offline tests, live endpoint probes, one
complete authenticated scrape, and a disposable SQLite import/replay check. The
Redis-backed crawler has completed all code milestones, offline failure and
concurrency tests, production-adapter tests, and the real local HTTP import path;
live Redis and authorized Instagram validation remain. Local SQLite and the HTTP
boundary are verified end to end.
Managed PostgreSQL is fully implemented at the code and schema level but must
pass live service and HTTP integration testing before production deployment.
Remote deployment also requires TLS termination, an explicit security policy,
rate limits, and tested backup/restore operations. The split-service Compose
deployment is documented and statically verified, but still requires its first
live Docker build and startup check. Future changes should
preserve the identity, completeness, transaction, history, migration, and
single-authoritative-provider invariants documented above.
