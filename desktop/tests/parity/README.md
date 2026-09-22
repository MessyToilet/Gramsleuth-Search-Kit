# Desktop parity contract

These tests are the executable hand-off contract between the TypeScript web
implementation and the Qt desktop port. They are deliberately database-free:
later SQLite and PostgreSQL adapters must produce these same observable results.

The suite fixes five compatibility rules before persistence work begins:

1. Instagram IDs remain digit-only text, including values above signed 64-bit
   range and values with leading zeroes.
2. Duplicate user records collapse only when their complete identity agrees.
3. Imports are idempotent by import ID and content hash, and new snapshots must
   advance the persisted watermark.
4. Pages fetch `limit + 1`, return at most `limit`, and expose `hasMore`.
5. Relationship combinations implement union, intersection, and symmetric
   difference over per-subject sets.

Run only this contract with `ctest --preset debug -R parity`.
