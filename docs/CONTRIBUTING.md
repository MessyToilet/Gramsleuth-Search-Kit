# Contributing — Docs Hygiene Rule

* Branch: `feat/GSK-XXX-kebab` — `fix/`, `chore/`, `docs/` likewise.
* Commit: Conventional Commits `feat(db): … (#XXX)` — must reference GitHub issue.
* PR template checklist:
  * [ ] Updated `docs/architecture/*` if schema/import/graph changed
  * [ ] Updated `docs/user-manual/*` if UI changed
  * [ ] Added/updated ADR if decision changed
  * [ ] Or labeled `docs: no-change` with justification
  * [ ] `markdownlint` + `lychee` pass
* CODEOWNERS: `docs/** @docs-owners` separate from `desktop/src/** @code-owners`.
* Never edit `backend/database/migrations/001_initial.sql` — add `002_…`.

See `docs/README.md` for doc map.
