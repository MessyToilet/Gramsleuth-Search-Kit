# Desktop database connections

Build the Node backend with Node 22.13 or later and start the Rust desktop from the repository root.

```powershell
npm --prefix backend ci
npm --prefix backend run build
Set-Location search-kit
cargo run --locked
```

Choose a destination in **Settings**, then open **Datasets**. Drop one or more complete v1 snapshot JSON files or use **Choose files**. Check the destination and preview before clicking **Import ready files**. Try [the example snapshot](../backend/examples/snapshot.example.json) in a quick scan first. Each snapshot must contain both complete relationship lists. New snapshots must advance the database timestamp. Retry an uncertain write with the identical file and import ID.

The desktop has one active destination. Disconnect before switching. To keep a quick scan, reconnect to a persistent destination and import the original files there.

| Destination | Setup and behavior |
| --- | --- |
| Quick scan | Starts a fresh in-memory SQLite database. Disconnect discards the database and leaves input files alone. |
| SQLite | Open an existing compatible file or choose a new path. Connecting runs schema migrations. |
| Supabase / PostgreSQL | Paste a PostgreSQL URI for a direct connection or session pooler. Local example is `postgresql://user:password@localhost:5432/gramsleuth`. Percent-encode special characters in credentials. Only sslmode is accepted as a query parameter. Remote connections use verify-full. |
| Convex | Enter the deployment's HTTPS origin ending in `.convex.site` and the application token described below. |
| Data service | Use a Gramsleuth HTTPS API origin and its API key. Saved API profiles remain available here. |

For PostgreSQL use a dedicated role with an empty private schema as its default search path, or an existing compatible Gramsleuth schema. The role must be able to run migrations. Keep the schema outside any exposed Supabase Data API schemas. By default, a successful connection replaces the single startup destination in Windows Credential Manager or Linux Secret Service. The app stores the destination and credentials together and tries once on launch. Uncheck **Save in OS credential store and connect on startup** for a session that leaves the existing startup destination unchanged. Quick scans never replace it. Disconnect ends the current session. **Forget startup connection** removes the startup record without closing the current session or removing separately saved data service profiles. If the credential store is unavailable, connect manually. There is no plaintext fallback.

## Convex setup

Deploy the functions and indexes from `bot/convex-db/convex` to the intended environment. Set `GRAMSLEUTH_CONVEX_TOKEN` in that deployment to a private application secret. Anyone with this secret can read and upload snapshots. Never paste a deploy key into the desktop.

On connect the desktop reads completed snapshots through `POST /snapshots/read` in timestamp order and rebuilds a private in-memory SQLite search index. History must fit in memory and load within three minutes. Invalid snapshots or duplicate timestamps can prevent connection. Imports write to `POST /snapshots` in batches of up to 100 relationships before updating local search. Use a single writer and reconnect to see changes made by other clients. Partial uploads stay hidden until completed.
