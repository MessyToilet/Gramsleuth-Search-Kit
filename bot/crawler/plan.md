# Gramsleuth crawler implementation plan

**Status:** Code implementation complete on `dev/crawler-v1`. Offline,
production-adapter, concurrent-worker, and real backend HTTP tests pass. Live
Redis deployment and authorized Instagram smoke validation remain operational
acceptance checks.

**Completed milestones:** 0 through 8.

**Primary goal:** Run multiple independently supervised Instagram crawler
workers that discover users recursively, produce only complete Gramsleuth
version 1 snapshots, and import those snapshots into the one configured backend
database through the existing HTTP API.

**Current operator guide:** `bot/crawler/README.md` documents crawler setup,
operation, recovery, retention, metrics, and credential rotation. `bot/README.md`
remains the broader collection and application guide.

## 1. Required outcome

The crawler must provide all of the following:

- A crawler object tied to one authenticated Instagram bot/session.
- Seed input containing one or more permanent Instagram IDs.
- Explicit, bounded recursive depth.
- Redis-backed coordination, deduplication, retry state, leases, and worker
  heartbeats.
- Multiple crawler processes contributing safely to the same Gramsleuth
  database.
- Automatic import of completed snapshots through the backend API.
- Optional proxy assignment with a stable proxy per bot session.
- A CLI command-and-control interface initially, with an application-service
  boundary that a later admin panel can reuse.
- Safe pause, resume, cancel, retry, and status operations.
- Tests that do not require live Instagram access.
- Operational documentation and milestone commits made only after the relevant
  tests pass.

## 2. Current-state assessment

The files in `bot/crawler/` are a disposable prototype. They demonstrate the
original intent but should not be extended without restructuring:

- `__main__.py` and `redis.py` use package imports that do not match the current
  `python -m bot.crawler` package layout.
- `crawl.py` calls the old scraper functions directly and expects raw fields
  such as `pk` and `is_private`; the current scraper deliberately normalizes
  snapshot users to `{id, username, name}`.
- A target is removed from Redis before collection and has no lease, so a worker
  crash can lose the target permanently.
- Targets are marked scraped even when collection or pagination fails.
- There is no retry classification, backoff, dead-letter state, cancellation,
  depth tracking, run identity, or multi-worker ownership.
- The Redis schema is only two sets and cannot explain why a target is queued,
  running, skipped, failed, or complete.
- `scrape_from_list()` opens the seed file for writing and would erase it.
- `save()` is an unimplemented Neo4j placeholder and conflicts with the current
  SQLite/PostgreSQL architecture.
- There is no automatic backend import or protection against out-of-order
  imports from concurrent workers.
- Configuration is accepted without validation and Redis credentials, TLS,
  namespaces, and timeouts are not represented.
- There are no crawler tests or crawler-specific operator instructions.

The current authoritative scraper under `bot/scraper/` and the backend
`POST /api/v1/snapshots` route are the integration points to preserve.

## 3. Scope and non-goals

### Version 1 crawler scope

- Multiple worker processes on one host or on hosts that share Redis and a
  durable staging location.
- One active Instagram web session per worker identity, with one in-flight
  scrape per session by default.
- Permanent digit-only Instagram IDs as seed input.
- Complete followers and following collection for every successfully crawled
  target.
- Breadth-first recursive discovery up to a configured maximum depth.
- Automatic, ordered import into the database selected by the backend.
- CLI administration and machine-readable status output.

### Deferred work

- A browser admin panel. The initial CLI service boundary must make this a thin
  future client rather than a second scheduler implementation.
- External Instagram username-to-ID discovery. A username already stored in
  Gramsleuth may be resolved through the backend, but unknown usernames remain
  unsupported until a reliable resolver exists.
- A true private-mobile API transport. It should implement the same collector
  interface later and must maintain a genuine persistent mobile session.
- Cross-region scheduling, Redis clustering, and automatic failover.
- A general-purpose distributed blob store. Version 1 may use a shared staging
  directory; remote workers without shared storage require an object-store
  adapter before deployment.
- Partial/non-authoritative observations. A failed or interrupted relationship
  direction must never be imported through the authoritative snapshot route.
- Direct database writes from Python. All automated imports go through the
  provider-neutral backend HTTP API.

## 4. Invariants that implementation must preserve

These rules come from the project brief and are not optional:

1. Instagram IDs remain digit-only strings at every boundary. Never convert an
   ID with `int()` for storage or `Number()` in JavaScript.
2. `A -> B` means A follows B. Followers and following are two views of the
   same directed edge.
3. A snapshot is authoritative only after both directions reach terminal
   pagination and retain every page.
4. Any authentication failure, challenge, malformed page, repeated cursor,
   timeout, interruption, or cancellation prevents authoritative output.
5. Snapshot retries reuse the exact finalized `importId`, `snapshotAt`, and
   payload. A retry must not generate a new logical snapshot.
6. Imports must reach the backend in strictly increasing `snapshotAt` order.
   Scraping may be concurrent; finalization/import is serialized.
7. Recursive expansion happens only after the parent snapshot has been
   accepted as `imported` or `replayed` by the backend.
8. Redis and staged files are coordination state, not a second authoritative
   graph database. SQLite or PostgreSQL remains the single source of truth.
9. Redis delivery and worker execution are at-least-once. Target claims,
   finalized snapshots, and backend imports must therefore be idempotent.
10. Cookies, API keys, proxy credentials, database URLs, and challenge data are
    never logged, committed, or stored in ordinary Redis job payloads.

## 5. Proposed architecture

```text
CLI C2 / future admin panel
        |
        v
Crawler application service
        |
        +--> Redis run state, target dedupe, leased queues, retries, heartbeats
        |
        +--> one or more crawler workers
        |       |
        |       `--> WebCookieClient -> complete normalized collection
        |                              -> atomic staged result
        |
        `--> one ordered import coordinator
                |
                +--> finalize version 1 snapshot and stable import identity
                +--> POST /api/v1/snapshots
                `--> on success, enqueue next-depth discoveries
```

### Components

#### Crawler application service

Owns validation and state transitions used by both the CLI and the future admin
panel. It creates runs, validates seeds, changes run state, reports status,
retries eligible failures, and exposes no raw Redis details to callers.

#### Scheduler

Creates work messages for eligible targets, prevents duplicate active work,
moves delayed retries back to the work stream, and stops producing work for
paused, cancelled, completed, or failed runs.

#### Crawler worker

Claims one target, refreshes its lease while collecting, calls the injected
Instagram transport, writes one complete internal collection artifact
atomically, and submits only the artifact reference and checksum for ordered
finalization. It never imports directly.

#### Import coordinator

Runs as a singleton elected with a renewable Redis lock. It consumes staged
results in deterministic order, assigns the final monotonic timestamp, writes
the immutable version 1 snapshot, calls the backend, and expands the frontier
only after import success.

#### Redis

Stores bounded coordination metadata, not complete graph history. Redis loss
may require recreating a crawl run, but it must not corrupt already imported
database state.

#### Staging store

Stores complete collected bundles and finalized snapshots outside Git. Writes
use a temporary file followed by atomic replacement. Local multi-process
deployment uses a shared directory. Multi-host deployment requires the same
interface backed by shared storage.

## 6. Proposed package layout

The exact module names may change during implementation, but responsibilities
must stay separated:

```text
bot/crawler/
  __init__.py              validated crawler configuration
  __main__.py              CLI entry point only
  cli.py                   command parsing and output formatting
  service.py               run and target application operations
  models.py                typed run, target, job, and failure records
  redis_store.py           Redis keys and atomic state transitions
  scheduler.py             seed, discovery, retry, and completion scheduling
  worker.py                target claim, lease, collection, and staging
  importer.py              ordered snapshot finalization and API import
  backend_client.py        readiness, import-state, and snapshot HTTP client
  staging.py               atomic local/shared artifact interface
  proxy.py                 proxy parsing, assignment, cooldown, and redaction
  errors.py                stable failure categories
  README.md                setup, commands, recovery, and troubleshooting
```

The existing `crawl.py` and `redis.py` should be replaced or reduced to
compatibility shims only if a documented caller still needs them. Do not keep
two schedulers or two Redis schemas.

The scraper should expose a transport-neutral collection seam:

```text
bot/scraper/
  client.py or transport.py   collector protocol and WebCookieClient
  fetch.py                    web response parsing and pagination
  scrape.py                   collect, finalize, and standalone CLI helpers
```

The standalone `python -m bot.scraper` workflow must continue to work after the
refactor.

## 7. Run and target model

### Crawl run

A run represents one bounded crawl request and contains:

- `run_id`: generated opaque identifier.
- `state`: `created`, `running`, `paused`, `cancelling`, `cancelled`,
  `completed`, or `failed`.
- `seed_ids`: unique validated permanent IDs.
- `max_depth`: nonnegative integer.
- `created_at`, `started_at`, `updated_at`, and optional `finished_at`.
- Retry and pacing policy selected at creation time.
- Counts for discovered, queued, collecting, staged, importing, imported,
  skipped, retrying, and terminal failures.
- Optional operator label and notes; neither may contain credentials.

### Target

Target state is scoped to a run. The same Instagram ID may legitimately be
crawled in a later run to produce a newer snapshot.

- `target_id`: permanent Instagram ID string.
- `depth`: lowest known distance from any seed.
- `parent_id`: first parent that established the lowest depth, or `null` for a
  seed.
- `state`: `discovered`, `queued`, `collecting`, `staged`, `importing`,
  `imported`, `retry_wait`, `skipped`, `failed`, or `cancelled`.
- `attempt_count` and `last_error_category`.
- Current worker and lease expiry while collecting.
- Staged artifact path/key and SHA-256 checksum after collection.
- Final snapshot path/key, `importId`, `snapshotAt`, and payload hash after
  finalization.
- Backend import result and timestamps.

When a target is discovered more than once, an atomic operation retains the
lowest depth. It must never create concurrent work for the same `(run_id,
target_id)` pair.

## 8. Redis design

Use a configurable, versioned key prefix such as
`gramsleuth:crawler:v1`. Tests must use an isolated random prefix.

Recommended keys:

```text
<prefix>:runs                         set of run IDs
<prefix>:run:<run_id>                 run metadata hash
<prefix>:run:<run_id>:targets         set of discovered target IDs
<prefix>:run:<run_id>:target:<id>     target metadata hash
<prefix>:jobs:ready                   ordered set of claimable collection jobs
<prefix>:jobs:processing              leased jobs scored by expiry time
<prefix>:jobs:retry                   sorted set scored by not-before time
<prefix>:imports:ready                ordered set of staged results
<prefix>:imports:retry                sorted set scored by not-before time
<prefix>:workers                      set of worker IDs
<prefix>:worker:<worker_id>           heartbeat and non-secret capability hash
<prefix>:events                       capped audit/status stream
<prefix>:locks:importer               singleton import-coordinator lease
<prefix>:clock:last_snapshot_at       last timestamp assigned by the coordinator
```

The initial implementation uses sorted sets plus target hashes rather than
consumer groups. Claims atomically move a member from `jobs:ready` to
`jobs:processing`, record its worker and lease in the target hash, and reclaim
it after expiry. This keeps job state inspectable and makes delayed retries and
breadth-first ordering explicit. Redis 6.2 or newer and `redis-py` 5.x or 6.x
are the supported baseline.

Use atomic Redis transactions or small Lua scripts for operations that combine
deduplication with state changes:

- Create a run and enqueue unique seeds.
- Record a discovery only when its depth is new or lower.
- Transition a target from queued to collecting for one worker.
- Renew or release a worker lease.
- Record a staged artifact and publish its import message exactly once.
- Record import success and enqueue eligible next-depth targets.
- Move a retry-wait target back to the stream.
- Update counters and append the matching event together.

Redis keys must have a documented retention policy. Completed run details and
events may expire after an operator-configurable period, but active runs,
leases, retries, and unimported artifact references must never expire silently.

## 9. Recursive-depth semantics

Depth is defined as graph distance from the nearest seed:

- Depth `0`: collect each seed only.
- Depth `1`: collect seeds, then collect users found directly in either complete
  followers or following list.
- Depth `N`: after importing a target at depth `d < N`, enqueue newly discovered
  users at depth `d + 1`.

Traversal is breadth-first for predictability. A later discovery at a lower
depth updates the target before collection begins. If it has already been
collected, do not repeat it inside the same run; use the lower depth only when
deciding whether its known children are eligible.

Both relationship directions contribute discovery candidates. Preserve the
edge direction only in the snapshot; the frontier is a set of user IDs.

Private status, verification, follower count, and other raw transport hints are
not part of the version 1 snapshot user schema. If useful, they may be carried
as short-lived scheduling hints outside the snapshot. A privacy hint alone must
not be treated as authoritative. An inaccessible relationship response is
classified and skipped without producing a snapshot.

Cancellation stops new claims and recursive expansion. A worker may finish its
current HTTP request, but a result completed after cancellation is retained for
diagnostics and is not imported unless an operator explicitly resumes or
retries the target.

## 10. Scraper refactor and collection contract

Refactor the current global request configuration into an injectable client so
each worker owns its session, proxy, timeout, and pacing state. The recommended
interface is conceptually:

```python
class InstagramCollector(Protocol):
    def collect(self, user_id: str) -> CollectedBundle: ...
```

`CollectedBundle` contains the normalized subject and two complete direction
objects but no final `snapshotAt` or `importId`. Only the import coordinator
finalizes those fields.

Requirements for `WebCookieClient`:

- Use one `requests.Session` per worker.
- Derive `X-CSRFToken` from that session's configured cookie.
- Keep the browser user agent and cookie from the same authenticated session.
- Inject request transport and sleep/clock functions in tests.
- Validate every page shape before retaining it.
- Detect repeated cursors.
- Apply bounded connect/read timeouts.
- Support a cancellation check between pages.
- Expose structured failure categories without including response bodies that
  may contain private data.
- Return `complete: true` only after terminal pagination in both directions.

Keep `build_snapshot()` and the standalone scraper CLI compatible. The
standalone path may finalize immediately as it does today; the crawler path
must defer finalization to the ordered coordinator.

## 11. Ordered automatic import

Concurrent workers must not call `POST /api/v1/snapshots` independently. The
backend has a global strictly increasing snapshot watermark, so arrival order
must match timestamp order.

The import coordinator performs these steps:

1. Acquire and continually renew the singleton importer lease.
2. On startup, read the backend watermark from an authenticated read-only
   `GET /api/v1/import-state` endpoint and raise the Redis coordinator clock to
   at least that value. This small backend endpoint must be added before the
   crawler importer is enabled; it returns `{lastSnapshotAt: number | null}` and
   never exposes database credentials.
3. Read one staged-result message at a time.
4. Verify the artifact exists, its checksum matches, and both directions are
   complete.
5. If the target already has a finalized identity, reuse its `snapshotAt` and
   `importId` exactly.
6. Otherwise assign `snapshotAt = max(current Unix milliseconds,
   last_assigned + 1)` and atomically persist the new Redis clock plus the
   target's immutable timestamp/import ID. If the process stops before the
   final file is written, the next coordinator reconstructs it with this same
   identity.
7. Build one version 1 snapshot from the staged target and assigned identity.
8. Atomically write the finalized snapshot before making the HTTP request.
9. Submit it to `POST /api/v1/snapshots` with JSON content type and the optional
   backend bearer key.
10. Treat both `imported` and an exact `replayed` response as success.
11. Persist success before acknowledging the Redis message.
12. Enqueue eligible discoveries only after success.
13. Retry transient transport failures with the same finalized file.

Only one automated import coordinator is active per backend database. Manual
imports and transfers must not run concurrently with automated crawler imports.
This operational rule must be stated in `bot/crawler/README.md`.

If the backend rejects a snapshot as stale or reports a conflicting
`importId`, pause the import coordinator and require investigation. Never edit
the timestamp or import ID of an already finalized artifact to force it
through. A stale response commonly means another importer advanced the backend
watermark or clocks/configuration are inconsistent.

The coordinator must check backend readiness before importing. HTTP 413 is a
terminal configuration error for that artifact until
`GRAMSLEUTH_HTTP_MAX_BODY_BYTES` or the deployment path is deliberately
adjusted. Do not truncate a snapshot to fit the limit.

## 12. Staging and retention

Default ignored paths:

```text
bot/crawler/data/staged/<run_id>/<target_id>-<job_id>.json
bot/crawler/data/final/<run_id>/instagram-<target_id>-<snapshot_at>.json
bot/crawler/data/quarantine/<run_id>/...
```

The internal staged schema must be versioned separately from the public
snapshot schema. Every artifact receives a SHA-256 checksum.

Retention policy:

- Keep unimported and retryable artifacts indefinitely until an operator acts.
- Keep quarantined validation/conflict artifacts for diagnosis.
- Allow finalized, successfully imported snapshots to be pruned only by an
  explicit retention command and only after their import result is recorded.
- Never delete an artifact merely because a Redis message was acknowledged.
- Document that collected data is sensitive and should be stored on encrypted,
  access-controlled storage where available.

## 13. Bot sessions, rate control, and proxies

A crawler worker is tied to both a stable worker ID and one authenticated bot
session. `BOT_PK` identifies the signed-in Instagram account; it is not the
same thing as the worker ID and is not automatically a crawl seed.

Defaults should favor account safety over throughput:

- One in-flight target per bot session.
- Configurable delay with jitter between pages and targets.
- Exponential backoff for timeouts, HTTP 429, and eligible 5xx responses.
- A circuit breaker/cooldown after repeated throttling.
- Immediate worker disablement on authentication failure or challenge.
- No automatic challenge solving and no rapid proxy rotation after a challenge.

Proxy support:

- Accept either one proxy URL per worker or a credential-protected proxy pool
  configuration.
- Keep a bot session sticky to one proxy for the configured lease period.
- Validate proxy schemes and redact usernames/passwords in every display.
- Store only a proxy alias in Redis; keep the actual URL/credentials in local
  environment or protected configuration.
- Quarantine a failing proxy independently from the Instagram session.
- Test proxy selection with fake sessions; do not require an external proxy in
  automated tests.

## 14. Configuration

Configuration must be loaded once, validated at startup, and represented by a
typed settings object. Recommended variables:

```dotenv
# Redis coordination
CRAWLER_REDIS_URL=redis://127.0.0.1:6379/0
CRAWLER_KEY_PREFIX=gramsleuth:crawler:v1

# Worker identity and Instagram session
CRAWLER_WORKER_ID=worker-01
BOT_PK=12345678901234567890
INSTAGRAM_COOKIES=...
USER_AGENT=...

# Backend import
GRAMSLEUTH_API_BASE_URL=http://127.0.0.1:3000
# GRAMSLEUTH_API_KEY=...

# Local/shared staging
CRAWLER_STAGING_DIR=bot/crawler/data

# Reliability and pacing
CRAWLER_LEASE_SECONDS=120
CRAWLER_HEARTBEAT_SECONDS=15
CRAWLER_MAX_ATTEMPTS=5
CRAWLER_REQUEST_DELAY_SECONDS=1
CRAWLER_REQUEST_JITTER_FRACTION=0.25
CRAWLER_RETRY_BASE_SECONDS=30
CRAWLER_RATE_LIMIT_COOLDOWN_SECONDS=900

# Optional proxy alias/configuration
# CRAWLER_PROXY_ALIAS=proxy-east
# CRAWLER_PROXY_URL=http://user:password@proxy.example:8080
```

Use `REDIS_URL`, not separate unvalidated host and port strings, so passwords,
TLS, database selection, and managed Redis services can be supported. Maintain
backward compatibility aliases only if they are documented and tested.

Reject startup when required values are absent or malformed. Never print the
cookie, API key, Redis password, full Redis URL, or proxy credentials.

## 15. CLI command-and-control surface

The initial CLI should support human-readable output and `--json` for future
automation. Proposed commands:

```text
python -m bot.crawler run create --seed <id> [--seed <id> ...] --depth <n>
python -m bot.crawler run create --seed-file <path> --depth <n>
python -m bot.crawler run list
python -m bot.crawler run status <run_id>
python -m bot.crawler run pause <run_id>
python -m bot.crawler run resume <run_id>
python -m bot.crawler run cancel <run_id>
python -m bot.crawler target retry <run_id> <instagram_id>
python -m bot.crawler failures list <run_id>
python -m bot.crawler workers list
python -m bot.crawler worker start
python -m bot.crawler importer start
```

Seed files contain one digit-only Instagram ID per line. Ignore blank lines and
lines beginning with `#`; reject headers, usernames, malformed IDs, and numeric
coercion. Update `scrape_list.txt.example` when list ingestion is implemented.

All mutating commands should display the exact run/target and require
confirmation when an action would cancel work or retry a terminal failure.
Non-interactive automation may use an explicit `--yes` flag.

The future admin panel must call the same application-service operations or a
thin authenticated API around them. It must not manipulate Redis keys directly.

## 16. Failure taxonomy and retry policy

Use stable categories so operators and tests do not depend on exception text:

| Category | Examples | Default action |
|---|---|---|
| `transient_network` | timeout, connection reset, DNS failure | retry with backoff |
| `rate_limited` | HTTP 429 | long cooldown, then retry |
| `upstream_server` | eligible HTTP 5xx | retry with backoff |
| `auth_expired` | HTTP 401 or invalid session | disable worker; operator action |
| `challenge_required` | checkpoint/challenge response | disable worker; operator action |
| `target_unavailable` | deleted, blocked, inaccessible/private target | terminal skip |
| `invalid_response` | missing users array, invalid user record | limited retry, then quarantine |
| `pagination_loop` | repeated cursor | limited retry; never mark complete |
| `cancelled` | run cancelled between pages | no import |
| `staging_error` | disk unavailable or checksum mismatch | retry or quarantine |
| `backend_unavailable` | readiness failure, timeout, eligible 5xx | retry same snapshot |
| `backend_rejected` | validation failure or body too large | terminal configuration/code error |
| `import_order_conflict` | stale timestamp or import-ID conflict | pause importer and investigate |

Retry attempts must be bounded. Exhausted transient failures move to a visible
dead-letter/failed state and do not silently disappear. Operators can retry a
target explicitly after correcting the cause.

## 17. Observability and status

Emit structured one-line logs with:

- event name, run ID, target ID, depth, worker ID, attempt, duration, and result;
- page number and accumulated record count, but not returned user records;
- backend request ID when an import succeeds or fails;
- stable error category and redacted message.

Do not log cookies, headers, bearer tokens, proxy URLs, response bodies, entire
snapshots, or relationship lists.

Status must expose:

- run state and depth configuration;
- counts by target state;
- active workers and heartbeat age;
- current target per worker;
- queue, retry, and import backlog sizes;
- oldest queued/retry item age;
- success/failure rates and most recent error categories;
- importer leadership, last assigned timestamp, and backend readiness.

Use a capped Redis event stream for recent operational history. Long-term logs
belong in the deployment's log system, not unbounded Redis keys.

## 18. Security and operational boundaries

- Treat Instagram cookies, mobile sessions, Redis credentials, proxy
  credentials, API keys, snapshots, and relationship data as secrets or
  sensitive data.
- Keep all credential files and crawler data paths ignored by Git.
- Prefer TLS Redis and HTTPS API URLs outside localhost.
- Require backend bearer authentication before any non-loopback deployment.
- Do not allow arbitrary URLs, output paths, or Redis keys from a future admin
  panel.
- Validate that staging paths stay inside the configured staging root.
- Limit CLI/admin actions by authenticated operator role when the panel is
  added.
- Do not expose crawler controls on the public graph-explorer routes.
- Stop and alert on Instagram challenge/authentication events rather than
  repeatedly attempting access.

## 19. Test strategy

All default tests must run offline. No test may use the real `.env` cookie,
external proxies, or a persistent application database.

### Unit tests

- Configuration validation and secret redaction.
- Seed-file parsing and digit-only string preservation.
- Depth calculation and lower-depth rediscovery.
- Target deduplication and valid state transitions.
- Retry classification, backoff, maximum attempts, and cancellation.
- Worker lease acquisition, renewal, expiry, and reclaim.
- Proxy sticky assignment and cooldown.
- Atomic staging, checksum verification, and finalized-file reuse.
- Monotonic timestamp allocation with identical millisecond clocks.
- Backend-watermark synchronization after an empty Redis state or coordinator
  restart.
- Backend client handling of `imported`, `replayed`, authorization, 413,
  transient failures, stale imports, and conflicts.
- C2 command parsing plus human and JSON status output.

### Redis integration tests

Run against a disposable Redis database or randomized key prefix:

- Concurrent discovery enqueues one target.
- Multiple consumers cannot actively own the same target.
- A crashed worker's pending job is reclaimed after lease expiry.
- Retry scheduling becomes eligible at the correct time.
- Pause/cancel prevents new claims and expansion.
- Importer leadership permits one coordinator and supports lease takeover.
- Completed-run cleanup never removes active or unimported state.

If Redis is unavailable in the standard test environment, mark these tests as
an explicit integration suite and run them in CI with a disposable Redis
service. Unit tests should use a narrow fake store, not mock Redis command calls
throughout business logic.

### End-to-end tests

Use mocked Instagram pages, disposable Redis state, a temporary staging
directory, and a disposable SQLite backend:

1. Seed one user at depth 0, collect both directions, finalize, import, and
   observe run completion.
2. Crawl depth 1 with overlapping discoveries and prove each target is imported
   at most once per run.
3. Fail midway through pagination and prove no snapshot is finalized or
   imported.
4. Kill/reclaim a worker after staging and prove the existing artifact is
   reused rather than generating a conflicting import.
5. Retry a backend timeout and prove the same finalized payload is replay-safe.
6. Complete concurrent collections out of order and prove imports remain
   monotonic and serialized.
7. Pause, resume, and cancel a run without losing or importing forbidden work.

Live Instagram smoke tests are manual, count-limited, and performed only after
offline suites pass. Record no real user data in committed fixtures.

## 20. Implementation milestones

Work on a dedicated `dev/<task>` branch for features or `fix/<problem>` branch
for corrections. Each milestone ends with relevant tests passing, documentation
updated, and one focused commit. Do not combine the unrelated frontend layout
fix with crawler commits.

### Milestone 0: Baseline and decisions

Deliverables:

- Record the architecture and invariants from this plan.
- Confirm the chosen Redis client/version and minimum supported Redis version.
- Decide whether the first deployment is single-host shared staging or provide
  a shared-storage adapter before multi-host workers.
- Capture baseline scraper and backend test results.
- Add crawler test package scaffolding without changing runtime behavior.

Exit criteria:

- Existing scraper and backend tests pass.
- No credentials or collected data are added to Git.
- `HANDOFF.md` identifies crawler implementation as active and links this plan.

Suggested commit: `docs(crawler): define architecture and test baseline`

### Milestone 1: Transport-neutral scraper seam

Deliverables:

- Introduce the collector/client interface and injectable web client.
- Separate complete collection from final snapshot timestamp assignment.
- Preserve the standalone `python -m bot.scraper` behavior and output schema.
- Add injected session, proxy, timeout, clock, and cancellation hooks.
- Add offline tests for both standalone finalization and crawler collection.

Exit criteria:

- A crawler can obtain a complete internal bundle without writing a final
  snapshot.
- Existing scraper contract tests still pass.
- No incomplete direction can produce a complete bundle.

Suggested commit: `refactor(scraper): expose transport-neutral collection`

### Milestone 2: Redis state and scheduler

Deliverables:

- Typed configuration and `REDIS_URL` connection handling.
- Versioned Redis key schema and store interface.
- Run creation, seed validation, target state, leased sorted-set queues,
  retries, deduplication, pause/resume/cancel, and heartbeats.
- Atomic state-transition operations.
- Unit tests plus disposable-Redis integration tests.

Exit criteria:

- Concurrent seed/discovery operations cannot duplicate active target work.
- Abandoned work can be reclaimed.
- Every target has an inspectable state and error history.

Suggested commit: `feat(crawler): add redis-backed run scheduler`

### Milestone 3: One production-shaped crawler worker

Deliverables:

- Worker lifecycle, job claims, lease renewal, collection, cancellation checks,
  atomic staging, and failure classification.
- Structured redacted logs.
- Graceful shutdown that stops new claims and leaves reclaimable work.
- A fake-Instagram end-to-end test through staged output.

Exit criteria:

- One worker can drain depth-0 jobs reliably.
- Pagination failure, worker interruption, and staging failure never mark a
  target imported or complete.
- Restarting after a staged result reuses verified state.

Suggested commit: `feat(crawler): collect and stage leased targets`

### Milestone 4: Recursive discovery and seed lists

Deliverables:

- Breadth-first depth semantics and discovery after parent success.
- Multiple seeds, overlap deduplication, and lowest-depth tracking.
- Safe read-only seed-file parser and corrected example file.
- Run completion detection when no active, queued, staged, import, or retry work
  remains.

Exit criteria:

- Depth 0, 1, and multi-root overlap tests pass.
- A user is collected no more than once per run.
- Cancelled runs do not expand their frontier.

Suggested commit: `feat(crawler): add bounded recursive discovery`

### Milestone 5: Ordered backend import coordinator

Deliverables:

- Singleton importer lease and takeover behavior.
- Provider-neutral backend watermark query and authenticated
  `GET /api/v1/import-state` route with HTTP tests.
- Monotonic final timestamp assignment.
- Immutable finalized snapshot files and retry reuse.
- Backend readiness/authentication client and automatic snapshot import.
- Success-driven recursive expansion.
- Pause-on-stale/conflict behavior and operator-visible quarantine.

Exit criteria:

- Concurrent completed collections import in strict timestamp order.
- Network retry sends the identical payload.
- `imported` and `replayed` both produce one successful target state.
- A stale/conflicting rejection cannot be silently regenerated or skipped.
- Disposable SQLite end-to-end tests pass.

Suggested commit: `feat(crawler): serialize and import completed snapshots`

### Milestone 6: Multiple workers, pacing, and proxies

Deliverables:

- Worker discovery/heartbeats and concurrent consumer operation.
- One-session-per-worker enforcement.
- Delay, jitter, retry cooldown, and circuit-breaker policy.
- Sticky proxy assignment, redaction, health/cooldown state, and tests.
- Load/concurrency tests using mocked Instagram responses.

Exit criteria:

- Multiple workers contribute without duplicate target imports.
- A dead worker's job is reclaimed after lease expiry.
- An auth challenge disables only the affected worker/session.
- Logs and Redis inspection reveal no credentials.

Suggested commit: `feat(crawler): support supervised multi-worker crawling`

### Milestone 7: CLI C2 and operator documentation

Deliverables:

- Complete run, target, failure, worker, and importer CLI commands.
- Human-readable and `--json` output.
- `bot/crawler/README.md` with Redis setup, environment variables, startup
  order, seed files, examples, recovery, retention, and troubleshooting.
- Updates to root `README.md`, `bot/README.md`, and `HANDOFF.md`.

Exit criteria:

- A new operator can start Redis/backend/importer/worker, launch a run, inspect
  it, pause/resume it, and recover a failed target from documentation alone.
- Destructive/cancellation actions require confirmation or `--yes`.
- CLI contract tests pass.

Suggested commit: `feat(crawler): add command and control operations`

### Milestone 8: Hardening and admin-panel readiness

Deliverables:

- Retention and cleanup command with dry-run output.
- Capped event history and documented metrics/log integration.
- Backend/API and Redis TLS deployment validation.
- Failure-injection tests for Redis outage, backend outage, disk exhaustion,
  importer loss, and graceful recovery.
- A documented authenticated service boundary for the later admin panel.

Exit criteria:

- No tested failure mode creates a partial authoritative snapshot, loses an
  unimported artifact, duplicates an active target, or bypasses import ordering.
- Backup, recovery, and credential-rotation procedures are documented.
- The handoff accurately states production limitations and live-validation
  status.

Suggested commit: `chore(crawler): harden operations and recovery`

## 21. Definition of done

Crawler version 1 is complete when:

- All milestone exit criteria pass.
- At least two worker processes can execute one recursive run against mocked
  Instagram traffic and a disposable Redis/backend stack.
- Every accepted target produces exactly one complete version 1 snapshot per
  run and one imported/replayed database result.
- Interrupted pagination never changes the database.
- Recursive depth, target deduplication, leases, retries, and cancellation are
  demonstrably correct.
- Import timestamp ordering remains correct under out-of-order worker
  completion and importer restart.
- Secrets are absent from Git, Redis job payloads, CLI status, and logs.
- `bot/crawler/README.md`, `bot/README.md`, root `README.md`, and `HANDOFF.md`
  describe the implemented behavior rather than future intent.
- A limited live smoke test is completed with operator-owned accounts after all
  offline tests pass.

## 22. Known risks and mitigations

| Risk | Mitigation |
|---|---|
| Instagram private endpoints change | Isolate response parsing behind a client and fail closed on unknown shapes. |
| Authentication expiry or challenge | Disable the affected worker, retain its job, and require operator action. |
| Rate limiting/account restriction | Single in-flight scrape per session, jitter, cooldown, circuit breaker, and conservative manual smoke tests. |
| Worker crash loses a target | Renewable sorted-set leases and reclaim after expiry. |
| Duplicate delivery/import | Atomic target states, immutable staged/final files, stable import IDs, and backend replay handling. |
| Concurrent imports violate the watermark | One elected import coordinator and serialized finalization/import. |
| Redis state is restored behind the database watermark | Synchronize the coordinator clock from the backend's authenticated import-state endpoint before consuming results. |
| Redis outage | Stop new work, keep staged files durable, and resume from recorded state after Redis recovery. |
| Staging disk fills | Preflight free-space checks, terminal staging errors, visible backlog, and explicit retention tools. |
| Snapshot exceeds API body limit | Detect 413, retain the artifact, and adjust reviewed deployment limits; never truncate data. |
| Multiple hosts cannot see staged files | Require shared storage adapter before multi-host deployment. |
| Sensitive relationship data leaks | Ignored paths, redacted logs, access-controlled storage, TLS outside localhost, and documented retention. |

## 23. Separate frontend aspect-ratio fix

This task is unrelated to crawler implementation and must use a separate
`fix/frontend-aspect-ratio` branch and commits.

Goal: keep the desktop graph explorer and all controls inside the viewport at
supported desktop aspect ratios. Mobile layout is explicitly out of scope.

Plan:

1. Reproduce overflow at representative desktop viewports, including
   1024x720, 1280x720, 1366x768, 1440x900, 1920x1080, and an ultrawide size.
2. Identify fixed widths, minimum-content sizing, absolute positioning, toolbar
   gaps, and inspector/canvas calculations that cause horizontal or vertical
   overflow.
3. Convert the shell to bounded grid/flex tracks using `minmax(0, 1fr)`,
   `min-width: 0`, clamped inspector/header widths, and explicit overflow
   behavior where appropriate.
4. Allow desktop controls to compact or wrap without covering the canvas or
   rendering off-screen. Preserve the current control order and shortcuts.
5. Verify the graph canvas resizes when the inspector opens/closes and when the
   browser aspect ratio changes, without resetting graph state.
6. Add browser-level viewport assertions or screenshot coverage after the
   accepted layout is confirmed manually.
7. Run frontend typecheck, unit tests, production build, and the new viewport
   checks before committing.

Acceptance criteria:

- No required control, dialog, footer, inspector content, or status display is
  rendered outside the supported desktop viewport.
- The page does not gain unintended horizontal scrolling.
- Search, Build, Import snapshot, relationship layers, layout controls, Clear,
  Clean, Save image, footer shortcuts, and inspector toggling remain usable.
- Resizing does not destroy the current graph, selection, Clean scope, or node
  positions.
- Mobile-specific navigation and touch redesign are not introduced.
