# Recovering interrupted relationship snapshots

Run these commands from the repository root with the Python environment active.

    python -m bot.scraper 123 --direction followers
    python -m bot.scraper 123 --direction following
    python -m bot.scraper 123

The first two commands collect one list each. Once both lists are available,
the second successful command publishes a normal snapshot and clears the
checkpoint. The third command illustrates the default mode. It resumes
unfinished work or starts a new snapshot if the previous one finished.

Default collection tries followers first. A 429 stops the job immediately.
Respect Retry-After when present and rerun after the restriction clears.
There is no automatic CLI retry. A failed direction restarts from page one.
Pages from an interrupted list are never treated as a complete list.

The CLI stores sensitive relationship data under .partial in the output
directory. Keep this directory private. Recovery files contain the subject ID,
completed lists, collection times (Unix seconds), and failedDirection. They
omit cookies, raw responses and cursors. Reuse requires the same subject,
output directory and cookie header. Use --fresh to discard this checkpoint.
Use one writer per subject and output directory.

A direction expires for reuse after 24 hours. Files from abandoned jobs can
remain on disk and can be deleted when those jobs are idle. A resumed snapshot
uses its finalization time and can combine lists observed at different times.
Use --fresh to collect both lists in a single run.

Crawler retries share staging storage within a run. The Rust built-in provider
keeps recovery data in a temporary directory for its session. Submit a new job
in the same session after a failure. Replaying the same job ID returns the
previous result. External providers are unchanged.

Only completed pairs enter the version 1 importer. A missing list never becomes
an empty list, so a partial collection cannot trigger unfollows. A genuinely
empty list with terminal pagination remains valid.
