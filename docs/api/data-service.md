# IDataService API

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
