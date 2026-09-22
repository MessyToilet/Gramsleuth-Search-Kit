# Gramsleuth containers

Gramsleuth uses separate containers because the frontend, API, Redis state,
ordered importer, and authenticated Instagram workers have different security,
persistence, scaling, and restart requirements. Compose joins them into one
operator workflow without putting several long-running processes in one image.

```mermaid
flowchart LR
    Browser["Browser :8080"] --> Frontend["Frontend / Nginx"]
    Frontend -->|"same-origin /api and /health"| Backend["Backend API"]
    Backend --> Database["SQLite volume or PostgreSQL"]
    Importer["Crawler importer"] --> Backend
    Importer --> Redis["Redis coordination"]
    Worker["Crawler worker"] --> Redis
    Worker --> Instagram["Instagram / sticky proxy"]
    Worker --> Artifacts["Shared crawler-data volume"]
    Importer --> Artifacts
```

Only the frontend port is published. Nginx serves the built React application,
proxies API requests to the private backend service, and injects the backend
bearer key on the server side. Redis and the backend are not exposed to the
host network.

## Files

- `compose.yaml`: SQLite-based default stack.
- `compose.postgres.yaml`: optional local PostgreSQL override.
- `compose.workers.example.yaml`: pattern for a second independently
  credentialed worker.
- `docker.env.example`: non-secret configuration template.
- `backend/Dockerfile`: compiled Node API runtime.
- `frontend/Dockerfile`: Vite build served by Nginx.
- `bot/Dockerfile`: non-root Python crawler runtime shared by importer, CLI,
  and workers.

## Prerequisites

- Docker Desktop or Docker Engine
- Docker Compose v2 (`docker compose`)
- At least 2 GB of free memory for builds and the core stack

## Quick start with SQLite

From the repository root:

```powershell
Copy-Item docker.env.example docker.env
New-Item -ItemType Directory -Force docker-data/backups | Out-Null
```

Edit `docker.env`. Replace `GRAMSLEUTH_API_KEY` with at least 16 random,
URL-safe characters. A 32-byte hexadecimal key works well:

```powershell
$bytes = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
[Convert]::ToHexString($bytes).ToLower()
```

Start Redis, the API, the frontend, and the idle ordered importer:

```powershell
docker compose --env-file docker.env up -d --build
docker compose --env-file docker.env ps
```

Open `http://127.0.0.1:8080`, or the port selected by
`GRAMSLEUTH_WEB_PORT`. Check the proxied readiness route with:

```powershell
Invoke-RestMethod http://127.0.0.1:8080/health/ready
```

The backend migrates the database during startup. SQLite data, Redis AOF data,
and crawler artifacts live in the `backend-data`, `redis-data`, and
`crawler-data` named volumes. Backups are written below the ignored local
`docker-data/backups/` directory.

## Start one crawler worker

Set `BOT_PK`, `INSTAGRAM_COOKIES`, and `USER_AGENT` in `docker.env`. Treat that
file as a credential. Then enable the opt-in crawler profile:

```powershell
docker compose --env-file docker.env --profile crawler up -d crawler-worker
docker compose --env-file docker.env run --rm crawler-cli workers list
```

Create a bounded run:

```powershell
docker compose --env-file docker.env run --rm crawler-cli `
  run create --seed 12345678901234567890 --depth 1
```

The rest of the command-and-control interface is unchanged:

```powershell
docker compose --env-file docker.env run --rm crawler-cli run list
docker compose --env-file docker.env run --rm crawler-cli run status <run_id>
docker compose --env-file docker.env run --rm crawler-cli failures list <run_id>
docker compose --env-file docker.env run --rm crawler-cli metrics
docker compose --env-file docker.env run --rm crawler-cli events list --limit 50
```

## Multiple workers

Never use `--scale crawler-worker=N` with one credential set. Each worker needs
a unique `CRAWLER_WORKER_ID`, `BOT_PK`, browser cookie, matching user agent, and
optional sticky proxy.

`compose.workers.example.yaml` defines a second worker using the `_02`
variables in `docker.env`:

```powershell
docker compose `
  -f compose.yaml `
  -f compose.workers.example.yaml `
  --env-file docker.env `
  --profile crawler up -d
```

Copy that override pattern for more accounts. All workers share Redis and the
crawler-data volume, but the Redis bot-session lock prevents accidental
concurrent use of one account.

## PostgreSQL instead of SQLite

Set a URL-safe `POSTGRES_PASSWORD` in `docker.env`, then include the override:

```powershell
docker compose `
  -f compose.yaml `
  -f compose.postgres.yaml `
  --env-file docker.env up -d --build
```

The override starts PostgreSQL 17, points the backend at it, and persists its
cluster in `postgres-data`. This is a local deployment option, not a substitute
for a managed provider's backups, encryption, monitoring, and high availability.

To use a managed PostgreSQL service instead, keep `compose.yaml`, set
`GRAMSLEUTH_DATABASE_PROVIDER=postgresql` and `DATABASE_URL` in `docker.env`,
and do not include the local PostgreSQL override. The backend has an egress
network for that connection.

## Backups

Create and verify a consistent SQLite backup while the service is running:

```powershell
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$file = "/backups/gramsleuth-$stamp.sqlite"
docker compose --env-file docker.env exec backend `
  node dist/database/sqlite-backup.js $file
docker compose --env-file docker.env exec backend `
  node dist/database/verify-sqlite.js $file
```

The result appears in `docker-data/backups/` on the host. PostgreSQL deployments
should use `pg_dump` plus tested provider-level snapshots. Redis and the
`crawler-data` volume must be backed up at the same logical checkpoint; see
`bot/crawler/README.md` for ordered-import restore precautions.

## Operations

```powershell
docker compose --env-file docker.env logs -f
docker compose --env-file docker.env restart backend frontend
docker compose --env-file docker.env stop
docker compose --env-file docker.env down
```

`down` preserves named volumes. Do not add `--volumes` unless permanent
database, Redis, and crawler state is intentionally being destroyed and has a
verified backup.

Container health checks cover Redis, backend readiness, and the frontend/API
proxy. Inspect crawler liveness through `workers list`, `metrics`, and events;
the worker and importer already use graceful signal handling and Redis leases.

## Security and deployment boundaries

- `docker.env` is ignored by Git, but values are still visible to trusted
  Docker administrators through container metadata. Use a platform secret
  manager for production.
- Use hexadecimal or otherwise URL/config-safe secrets. The Nginx template
  inserts the API key into a quoted proxy header, and the PostgreSQL override
  places its password in a connection URL.
- `CRAWLER_PLAINTEXT_HOST_ALLOWLIST=redis,backend` is limited to the isolated
  Compose network. Do not add public hosts. External Redis and API URLs must use
  `rediss://` and `https://`.
- Compose serves HTTP on the host for local or private-network use. Put the
  frontend behind a trusted HTTPS reverse proxy before internet exposure.
- Do not publish ports 3000 or 6379. Browser traffic must use the same-origin
  Nginx proxy so the backend key never enters frontend JavaScript.
- Do not run manual snapshot imports or database transfers while the crawler
  importer is active.

## Troubleshooting

Validate the fully resolved configuration without printing secret values:

```powershell
docker compose --env-file docker.env config --quiet
```

If the core stack waits during startup, inspect `docker compose ps` and the
backend or Redis logs. If a worker exits immediately, confirm its permanent bot
ID, complete cookie header, matching user agent, and unique worker ID. If the
frontend returns `502`, the backend has not passed readiness or the shared API
key is inconsistent.
