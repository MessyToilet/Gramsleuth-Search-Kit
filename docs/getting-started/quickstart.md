# Quickstart — 5 Minutes to First Graph

> Stub — filled in GSK-M01. Authoritative 5-minute path.

1. Install prerequisites: `getting-started/installation.md`
2. Build: `cmake --preset release && cmake --build --preset release`
3. Run: `.\build\release\Gramsleuth.exe`
4. Settings → Add Connection → `local-sqlite` → path `backend/data/gramsleuth.sqlite` → Test → Set Active
5. Display → Import → select `backend/examples/snapshot.example.json` → Preview → Confirm
6. Display → Build → search `@example_user` → select root → inspect graph

Troubleshooting: `operations/backup-restore.md`, `user-manual/display-page.md`.
