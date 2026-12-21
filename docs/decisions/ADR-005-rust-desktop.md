# ADR-005 — Rust desktop with egui and eframe

Accepted for new desktop work on 2026-12-21. Supersedes [ADR-001](ADR-001-qt-framework.md) for that scope. The Qt client remains a rollback option through SK-20.

## Toolkit decision

Target Windows x64 and Linux x64. Use egui 0.31.1 for immediate-mode widgets and graph painting with eframe 0.31.1 for windows and the glow renderer. Enable default_fonts, x11 and wayland alongside glow. Keep navigation, selection and camera state in Rust. Send immutable results from background workers, request repaint on completion and discard stale session results.

| Candidate | Implications for this graph |
| --- | --- |
| egui with eframe | A single paint function handles per-frame camera state and can run without a window in tests. Repeated tessellation costs CPU. Cull and page before scaling up. |
| Iced | Canvas caching suits stable geometry. Camera changes need explicit cache invalidation and event handling. Message routing would be useful for job views. |
| Slint | Declarative forms suit settings. A custom dense graph needs a separate drawing surface and input bridge. |

Only egui was measured. Choose it for the shared headless and native rendering path. Revisit rendering if SK-16 finds frame stalls on large graphs.

## Rendering experiment

From [spikes/graph](../../spikes/graph), run the following.

~~~sh
cargo test --locked --release
cargo run --locked --release
cargo run --locked --features eframe
~~~

The first command injects keyboard events and verifies selection wrapping and reversible camera movement. The second measures CPU time for egui input, painting and tessellation. On Windows x64 with Rust 1.100.1, 20 warmup frames and 300 sampled frames at 1280 by 720 with 1,000 synthetic nodes and 999 edges gave **0.634 ms median and 0.9653 ms p95**. The camera moves horizontally each frame. This excludes GPU presentation, layout and network I/O.

The last command opens the interactive version. Left and right cycle the gold selection, WASD or dragging pans, and up/down or the wheel zooms. Native presentation and Linux performance still need manual verification.

## Service lifetime and recovery

1. Start disconnected. Load nonsecret profile metadata. Resolve secrets from the OS store when connecting.
2. For local SQLite, launch an owned TypeScript backend on authenticated loopback with the chosen path. Wait for readiness with a deadline. For external PostgreSQL connect through the service with TLS. Never silently change databases.
3. Route file and provider snapshots through one ordered, profile-bound import queue. Python runs separately and remains optional. Providers cannot access database credentials.
4. Stop accepting work before switching profiles or exiting. Drain writes, cancel reads, clear cached state, then shut down and reap owned processes only. Surface failures with redacted diagnostics.
5. Before upgrade, back up the database and test compatibility on a copy. To roll back, stop the Rust client and its service, then start the previous Qt release against a verified compatible copy. Restore a tested backup to a separate location if schemas differ. Preserve newer writes for reconciliation. Keep web deployment independent.
