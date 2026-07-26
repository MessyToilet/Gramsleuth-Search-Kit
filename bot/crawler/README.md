# Gramsleuth crawler operations

The crawler coordinates one or more authenticated Instagram collection workers,
recursively discovers permanent user IDs to a bounded depth, stages only
complete relationship bundles, and sends finalized version 1 snapshots to the
Gramsleuth backend in strict timestamp order.

The current crawler is operated from the command line. A future admin panel can
reuse `CrawlerService`; it must not manipulate Redis keys directly.

## Safety model

- Every Instagram ID remains a digit-only string.
- Both followers and following must reach terminal pagination before staging.
- Workers collect concurrently, but one elected importer finalizes and imports
  snapshots serially.
- Recursive expansion happens only after the backend accepts or replays the
  parent snapshot.
- A worker crash leaves a reclaimable lease. A backend timeout retries the exact
  same finalized snapshot.
- Authentication or challenge responses disable only the affected worker.
- Manual snapshot imports and database transfers must not run while the crawler
  importer is active.

## Requirements

- Python 3.10 or newer
- Redis 6.2 or newer
- `redis-py` 5.x or 6.x
- Running Gramsleuth backend API
- One authenticated Instagram browser session per active crawler worker
- Shared access to `CRAWLER_STAGING_DIR` when worker and importer processes run
  on different hosts
- Optional Docker Engine/Desktop with Compose v2 for container operation

Install the Python dependencies from the repository root:

```powershell
.\venv\Scripts\python.exe -m pip install -r bot\requirments.txt
```

The current workstation does not have a Redis server installed. Use a local
Redis 6.2+ service or a managed Redis URL. Use `rediss://` when TLS is required.

## Configuration

The Python packages load the repository-root `.env`. Backend configuration
remains independently stored in `backend/.env`.

```dotenv
# Shared crawler coordination
CRAWLER_REDIS_URL=redis://127.0.0.1:6379/0
CRAWLER_KEY_PREFIX=gramsleuth:crawler:v1
CRAWLER_STAGING_DIR=bot/crawler/data
# Only for explicit isolated-network names such as the supplied Compose stack:
# CRAWLER_PLAINTEXT_HOST_ALLOWLIST=redis,backend

# Backend API used by the ordered importer
GRAMSLEUTH_API_BASE_URL=http://127.0.0.1:3000
# GRAMSLEUTH_API_KEY=replace-with-the-backend-key

# Unique worker and its authenticated Instagram account
CRAWLER_WORKER_ID=worker-01
BOT_PK=12345678901234567890
INSTAGRAM_COOKIES='complete browser Cookie request header'
USER_AGENT='matching browser User-Agent'

# Lease, retry, and pacing policy
CRAWLER_LEASE_SECONDS=120
CRAWLER_HEARTBEAT_SECONDS=15
CRAWLER_MAX_ATTEMPTS=5
CRAWLER_REQUEST_DELAY_SECONDS=1
CRAWLER_REQUEST_JITTER_FRACTION=0.25
CRAWLER_RETRY_BASE_SECONDS=30
CRAWLER_RATE_LIMIT_COOLDOWN_SECONDS=900

# Optional sticky proxy for this bot session
# CRAWLER_PROXY_ALIAS=proxy-east
# CRAWLER_PROXY_URL=http://user:password@proxy.example:8080
```

Rules:

- `CRAWLER_WORKER_ID` must be unique for each live worker process.
- Do not run two worker IDs with the same `BOT_PK`; Redis prevents concurrent
  ownership, but the second process will remain blocked.
- Keep a bot session on one stable proxy. Do not rotate proxies in response to
  an Instagram challenge.
- Never commit `.env` or crawler data. Cookies, API keys, Redis/proxy passwords,
  snapshots, and relationships are sensitive.
- Use a unique key prefix for each authoritative backend database.
- Remote Redis URLs must use `rediss://`; remote backend URLs must use
  `https://`. Plaintext URLs are accepted only for loopback development.
- `CRAWLER_PLAINTEXT_HOST_ALLOWLIST` is an explicit exception for isolated
  container-network hostnames. Never add a public or remotely routed host.

## Container operation

The repository includes separate frontend, backend, and crawler images plus a
Compose stack with Redis and shared persistent storage. The worker is behind an
opt-in profile so the core application can start without Instagram credentials.
See [`../../docker/README.md`](../../docker/README.md) for configuration,
commands, PostgreSQL override, worker scaling, backup, and security boundaries.

Each additional container worker still requires its own authenticated bot
session and optional sticky proxy. Do not use Compose replica scaling to clone
one `BOT_PK` and cookie across workers.

## Startup order

### 1. Start Redis

Start or connect to Redis, then confirm the configured URL is reachable using
the provider's normal health tool. The crawler validates connectivity before a
command uses the production store.

### 2. Start the backend

From `backend/`:

```powershell
& 'C:\Program Files\nodejs\npm.cmd' run api:start
```

The crawler importer calls:

- `GET /health/ready`
- `GET /api/v1/import-state`
- `POST /api/v1/snapshots`

The two `/api/v1/*` routes require the configured bearer key.

### 3. Start the ordered importer

From the repository root:

```powershell
.\venv\Scripts\python.exe -m bot.crawler importer start
```

Only one importer becomes leader for a crawler key prefix. A standby process
waits until the lease becomes available. At startup, the leader synchronizes
its timestamp clock from the backend watermark before claiming staged results.

### 4. Start one or more workers

```powershell
.\venv\Scripts\python.exe -m bot.crawler worker start
```

For multiple workers, give each process its own worker ID, bot ID, matching
cookie/user agent, and optional sticky proxy. Each worker owns one persistent
HTTP session and processes one target at a time.

### 5. Create a crawl run

One seed at depth 0:

```powershell
.\venv\Scripts\python.exe -m bot.crawler run create --seed 12345678901234567890 --depth 0
```

Multiple seeds with one recursive layer:

```powershell
.\venv\Scripts\python.exe -m bot.crawler run create `
  --seed 12345678901234567890 `
  --seed 23456789012345678901 `
  --depth 1 `
  --label research-set-a
```

Seed file:

```powershell
Copy-Item bot\crawler\scrape_list.txt.example bot\crawler\scrape_list.txt
.\venv\Scripts\python.exe -m bot.crawler run create `
  --seed-file bot\crawler\scrape_list.txt `
  --depth 1
```

The seed file accepts one permanent digit-only ID per line. Blank lines and
lines beginning with `#` are ignored. Headers and usernames are rejected.

Depth meanings:

- `0`: collect seeds only.
- `1`: collect seeds and users directly found in either relationship list.
- `N`: continue breadth-first until graph distance `N`.

## Command reference

```text
python -m bot.crawler run create --seed <id> [--seed <id> ...] --depth <n>
python -m bot.crawler run create --seed-file <path> --depth <n>
python -m bot.crawler run list
python -m bot.crawler run status <run_id>
python -m bot.crawler run pause <run_id>
python -m bot.crawler run resume <run_id>
python -m bot.crawler run cancel <run_id> [--yes]
python -m bot.crawler target retry <run_id> <instagram_id> [--yes]
python -m bot.crawler failures list <run_id>
python -m bot.crawler workers list
python -m bot.crawler events list [--limit <n>]
python -m bot.crawler metrics
python -m bot.crawler maintenance cleanup --older-than-days <n>
python -m bot.crawler maintenance cleanup --older-than-days <n> --apply --yes
python -m bot.crawler worker start
python -m bot.crawler importer start
```

Put `--json` before the top-level command for compact machine-readable output:

```powershell
.\venv\Scripts\python.exe -m bot.crawler --json run status <run_id>
```

Cancel and retry prompt for confirmation unless `--yes` is supplied.
Cleanup is a dry run unless both `--apply` and `--yes` are supplied.

## Events and metrics

`events list` returns the newest entries from a capped operational history.
Events contain identifiers, state changes, and redacted errors; they must never
contain cookies, API keys, or proxy credentials. `metrics` reports run, target,
queue, retry, failure, worker, importer, and artifact counts suitable for a
later authenticated admin panel or an external collector. Both commands use
`CrawlerService`; integrations must not read or mutate Redis keys directly.

Recommended alerts include a growing staged/import-retry backlog, an importer
lease with no recent progress, disabled workers, repeated rate-limit cooldowns,
expired collection leases, staging-space errors, and a paused run caused by an
import identity conflict.

## Run states

- `running`: scheduler may claim work and importer may expand discoveries.
- `paused`: no new collection or import claims; existing requests stop at the
  next cancellation/progress check.
- `cancelled`: queued/retry targets are cancelled and no recursion expands.
- `completed`: no queued, collecting, staged, importing, or retry work remains.
- `failed`: reserved for unrecoverable run-level failures.

Target status and failure categories are visible through `run status` and
`failures list`. Retrying a collected import failure reuses its staged/final
identity. Retrying a collection failure queues collection again.

## Failure handling

- Network timeouts and eligible HTTP 5xx responses retry with exponential
  backoff.
- HTTP 429 enters a long worker cooldown before retry.
- HTTP 401 or 403 disables the affected worker and requires a refreshed session
  or challenge resolution by the operator.
- A repeated pagination cursor never produces authoritative output.
- HTTP 413 retains the full artifact; increase the reviewed API/proxy body limit
  rather than truncating it.
- A stale timestamp or conflicting import ID pauses the run. Stop other
  importers, inspect the backend watermark, and resolve the source-of-truth
  conflict before explicitly retrying.

## Recovery

### Worker process stops

Start the worker again with its stable worker ID and bot session. After the
lease expires, another worker can reclaim the target. If an atomic staged file
already exists, it is checksum-verified and reused without another live scrape.

### Importer process stops

Start `importer start` again. The new leader reclaims the expired import lease,
reuses the reserved `snapshotAt` and `importId`, verifies the finalized file,
and retries. A prior accepted request returns `replayed` safely.

### Redis becomes unavailable

Workers stop making safe state transitions and retain any files already written.
Restore Redis before restarting components. Do not delete staged or finalized
files during recovery.

### Backend becomes unavailable

The importer blocks later snapshots behind the failed finalized snapshot so a
newer timestamp cannot overtake it. It retries the same payload after backoff.

## Data and retention

Crawler data defaults to:

```text
bot/crawler/data/staged/<run_id>/<target_id>.json
bot/crawler/data/final/<run_id>/instagram-<target_id>-<snapshot_at>.json
```

These paths are ignored by Git. Do not manually remove unimported, failed, or
quarantined artifacts. The cleanup command considers files only for completed
runs and only when the target has a recorded successful import. It also refuses
paths outside the configured staging root.

Preview files older than 30 days:

```powershell
.\venv\Scripts\python.exe -m bot.crawler maintenance cleanup --older-than-days 30
```

Review that output, back up any required evidence, then explicitly apply the
same selection:

```powershell
.\venv\Scripts\python.exe -m bot.crawler maintenance cleanup `
  --older-than-days 30 --apply --yes
```

### Backup and recovery

Back up Redis with the provider's consistent snapshot mechanism and back up the
entire crawler staging root at the same logical checkpoint. Protect both as
sensitive relationship data. A Redis-only restore can reference missing files;
a files-only restore cannot reconstruct leases or import identities. After a
restore, keep workers stopped, verify the backend import watermark, confirm the
staged/final checksums, start one importer, and only then restart workers.

If Redis was restored behind the backend, the importer synchronizes its clock
from `/api/v1/import-state`; do not lower the backend watermark or edit finalized
files. If an artifact is missing or corrupt, keep the run paused and recover the
matching backup rather than recollecting under an existing import identity.

### Credential rotation

Pause active runs, stop the affected worker/importer process, rotate the secret
at its source, update the process environment, and restart. Rotate Instagram
cookies per bot session, proxy credentials per sticky assignment, the backend
bearer key on both sides, and Redis credentials through the provider. Never
place old or new values in CLI arguments, Redis payloads, logs, or issue reports.
Resume only after readiness and a redacted status check succeed.

## Tests

Run the offline suite from the repository root:

```powershell
.\venv\Scripts\python.exe -m pip install -r bot\requirments-dev.txt
.\venv\Scripts\python.exe -m unittest discover -s bot\tests -v
```

The development requirements include `fakeredis`, which exercises the
production Redis adapter in process without requiring a live service, and
PyYAML for the static Compose topology and proxy-contract tests.

Run the crawler through a real local HTTP API and disposable SQLite database
after building the backend:

```powershell
cd backend
& 'C:\Program Files\nodejs\npm.cmd' run build
cd ..
$env:CRAWLER_RUN_BACKEND_INTEGRATION = '1'
.\venv\Scripts\python.exe -m unittest bot.tests.test_crawler_backend_integration -v
Remove-Item Env:CRAWLER_RUN_BACKEND_INTEGRATION
```

Live Redis integration still requires a Redis 6.2+ service. Live Instagram
smoke tests are manual, count-limited, and run only after offline tests pass.

## Troubleshooting

### `redis` package is missing

Install `bot/requirments.txt` into the active virtual environment. The crawler
loads the Redis client lazily so offline tests and `--help` still work without
it.

### A second worker reports blocked

Check `workers list`. Two processes may be configured with the same `BOT_PK`, or
the previous worker lease may not have expired yet. Do not bypass the session
lock.

### Importer does not claim staged targets

Confirm the run is `running`, the backend readiness route succeeds, the bearer
key matches, no earlier import is waiting for retry, and this process owns the
importer lease.

### A run pauses after an import conflict

Another import path probably advanced the backend watermark. Stop automated and
manual imports, inspect `/api/v1/import-state`, retain the conflicting artifact,
and resolve ordering before retrying. Never edit a finalized timestamp merely
to force acceptance.
