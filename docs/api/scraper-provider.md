# Scraper provider protocol v1

The Rust client uses provider::Session for built-in and external adapters. Each job collects one subject. Only Search Kit sends accepted snapshots to its session-bound import queue. Providers receive a job ID and a permanent subject ID. Keep database configuration, profile identifiers, data service keys and import state out of requests. Explicitly allowlist child process environment variables.

## HTTP mapping

Use JSON over HTTPS with a provider-specific bearer token scoped to the configured origin. Reject redirects. Allow HTTP only for explicitly configured loopback tests. Append these paths to the configured base URL. Limit control replies to 64 KiB and status envelopes to 5 MiB plus 64 KiB before decoding. Use a per-request deadline and a bounded overall polling deadline.

| Method and path | Successful response |
|---|---|
| GET /v1/capabilities | 200 with capabilities |
| POST /v1/jobs | 202 with initial status or 200 with current status on replay |
| GET /v1/jobs/{jobId} | 200 with status |
| DELETE /v1/jobs/{jobId} | 200 with status after cancellation or 202 while pending |

### Discovery and submission

Reject unsupported protocol versions and either missing capability before submitting.

~~~json
{"protocolVersion":1,"completeSnapshotV1":true,"cancellation":true}
~~~

Generate a fresh random job ID for every new logical collection. Use 1 to 64 ASCII letters, digits, underscores or hyphens. Send the ID as the Idempotency-Key header and in the POST body. Permanent subject IDs are digit strings, including values beyond JavaScript integer precision.

~~~json
{"jobId":"test-01","subjectId":"12345678901234567890"}
~~~

Reserve the ID atomically per authenticated caller. Repeating the same request returns the existing job. A different subject under the same ID returns 409. After a submission timeout, poll by the original ID. Never silently create a new job. Retain terminal replies for at least 24 hours and never reuse a retired ID.

### Polling and cancellation

Statuses may skip intermediate steps. Poll queued or running jobs until a terminal reply or deadline. DELETE is idempotent. Continue polling an accepted cancellation until terminal. Completion can win the race, so suppress automatic import if the user already cancelled. Terminal states are immutable.

~~~json
{"jobId":"test-01","state":"queued"}
{"jobId":"test-01","state":"running"}
{"jobId":"test-01","state":"cancelled"}
{"jobId":"test-01","state":"failed","code":"collection_failed"}
{"jobId":"test-01","state":"succeeded","snapshot":{"schemaVersion":1,"importId":"import-test-01","snapshotAt":1784490600000,"subject":{"id":"12345678901234567890","username":"sample","name":null},"following":{"complete":true,"users":[]},"followers":{"complete":true,"users":[]}}}
~~~

Each line above is a separate response. A successful response carries one immutable v1 snapshot of at most 5 MiB. Both lists must be complete, even when empty. Preserve import ID and timestamp on replay. Session checks the job, subject, schema, completeness, size, timestamp and IDs. The backend validates user consistency and import ordering before committing. Never infer an empty list from a partial collection.

### Errors

An HTTP error describes the request. A failed job is a terminal status delivered over HTTP 200. Use stable codes and omit raw upstream diagnostics from the UI and logs.

~~~json
{"code":"rate_limited"}
~~~

| HTTP | Code |
|---|---|
| 400 | invalid_request |
| 401, 403 | unauthorized |
| 404 | not_found |
| 409 | conflict |
| 422 | unsupported |
| 429 | rate_limited |
| 502, 503 | unavailable |
| 504 | timeout |

Use collection_failed for collection errors and invalid_result for invalid or incomplete output. Respect Retry-After within the polling deadline. Retry transient reads with bounded backoff. An unknown state, code or malformed reply fails closed.

Run cargo test --locked --test provider from search-kit to check the examples and fake adapter.

## Built-in Python adapter

Create an isolated Python 3.11+ virtual environment, then use its interpreter to install the existing dependencies with `python -m pip install -r bot/requirments.txt`. The interpreter must have requests available in isolated mode. Check with `python -I -c "import requests"`. User-site packages are disabled. Redis, the crawler and a database connection are unnecessary for one-shot collection.

Construct `builtin::Builtin::new(python, script, cookie)` with trusted absolute paths to that interpreter and `bot/search_kit.py`, plus the scraper cookie from the caller. Pass the adapter to `Session::connect` and keep it alive for the UI session. Capabilities are static. Missing executables fail on submit, and missing Python dependencies produce a terminal unavailable error.

Each job owns a temporary working directory. The bridge reads subjectId and cookie via a JSON stdin pipe. It skips dotenv and inherits only SystemRoot on Windows. It suppresses diagnostics and emits a single UTF-8 terminal state on stdout. The Rust adapter binds the job ID, validates the snapshot and reaps the child before publishing results. Cancellation, dropping the provider or the one-hour timeout terminates the child. No database writes occur here.

Repeated submissions reuse the same in-memory result for the lifetime of the provider. Restarting the desktop loses that cache. Generate a new random job ID per logical collection and preserve successful snapshots for import retries. Use the queue to serialize writes. The built-in adapter does not share the HTTP provider's persistent replay window.

Run `cargo test --locked --test builtin` from search-kit with Python available on PATH. The offline fake uses the real validation and snapshot code. It needs only the standard library and makes no network requests.
