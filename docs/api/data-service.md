# Data service clients

## Rust Search Kit

The asynchronous [API client](../../search-kit/src/api/mod.rs) mirrors the TypeScript HTTP service. Construct one Client per profile with the service origin, optional bearer token and a positive total timeout up to 300 seconds. Use HTTPS outside loopback. The client disables proxies, redirects and automatic retries. It verifies the echoed X-Request-Id on success. Only the local correlation ID and HTTP status can appear in a service error. Tokens and response bodies stay out of diagnostics.

| Client methods | HTTP routes | Notes |
| --- | --- | --- |
| live, ready | /health/live, /health/ready | Public. Use authenticated import_state to confirm credentials. |
| user, by_username, name_prefix, search | /api/v1/users and subroutes | Keep IDs as strings. A missing exact lookup yields HTTP 404. |
| relationships, changes, history | /api/v1/users/{id}/followers, following, changes and /api/v1/relationships/history | Incoming means followers. Pass an optional as-of timestamp to relationships. |
| graph_view, graph_combine, graph_all | /api/v1/graph/view, combine and all | Page large queries. Only graph_all returns the full dataset. |
| import_state, import_snapshot | /api/v1/import-state, /api/v1/snapshots | Preserve the original import ID and inspect the watermark on recovery. |

Use a background Tokio runtime. Pass a cloned client into an async move block with Pending::spawn, and request an egui repaint from its completion callback. Poll try_take in the frame loop and remove the operation when it yields Some. Replacing the pending operation cancels the old worker and drops its buffered result. Clear pending operations and cached data when switching profiles. A cancelled POST may have committed on the server. Reconcile through the ingestion queue before retrying.

## Legacy Qt IDataService

`desktop/src/db/DataService.h` is the only data API intended for UI consumers.
Every operation returns `QFuture<T>` and runs on the service's worker pool. A
view must observe or await the future; it must not block the GUI thread.

## Operations

| Method | Result | Contract |
| --- | --- | --- |
| `getUserById` | `optional<User>` | Digit-only ID; empty result when absent |
| `searchUsers` | `Page<User>` | ID, username, and name prefix ranking |
| `getFollowing` / `getFollowers` | `Page<User>` | Current relationships only |
| `getHistory` | `Page<FollowPeriod>` | Newest period first |
| `graphCombine` | `Page<User>` | Incoming/outgoing UNION, INTERSECTION, or DIFFERENCE |
| `getImportState` | `ImportState` | Global watermark, if any |
| `importSnapshot` | `SnapshotImportResult` | Asynchronous write boundary for the ingestion engine |

Page requests use zero-based offsets, a default limit of 50, and a maximum
limit of 200. Set operations accept one subject for UNION and at least two for
INTERSECTION or DIFFERENCE, with a maximum of 20 unique IDs.

## Requests and Provider Switching

Each call generates a UUID request ID before it is queued. `requestStarted`
publishes the ID and operation name for diagnostics, and `lastRequestId()`
supports the application footer. Request IDs contain no connection secrets.

The backend is created lazily for the active `ConnectionManager` entry. When
the active entry changes, the cached backend is discarded; the next request
opens the newly selected provider. In-flight requests retain their original
backend and complete normally, so a switch cannot silently redirect a running
write.

Failures are stored in the `QFuture` exception channel. UI consumers should
surface a concise action and request ID, while logs may record provider type
and redacted endpoint but never a raw PostgreSQL URL.
