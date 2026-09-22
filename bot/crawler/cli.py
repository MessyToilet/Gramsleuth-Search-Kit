"""Command-and-control CLI for crawler runs, workers, and importer."""

from __future__ import annotations

import argparse
import json
import signal
import sys
import threading
from pathlib import Path
from typing import Any, Sequence, TextIO

from .backend_client import GramsleuthBackendClient
from .config import CrawlerSettings
from .importer import ImportCoordinator
from .redis_store import CrawlerStore, RedisCrawlerStore
from .retention import ArtifactRetention
from .runtime import build_worker
from .service import CrawlerService
from .staging import FileStagingStore


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m bot.crawler")
    parser.add_argument("--json", action="store_true", dest="json_output")
    commands = parser.add_subparsers(dest="command", required=True)

    run = commands.add_parser("run", help="create and manage crawl runs")
    run_commands = run.add_subparsers(dest="run_command", required=True)
    create = run_commands.add_parser("create")
    create.add_argument("--seed", action="append", default=[])
    create.add_argument("--seed-file", type=Path)
    create.add_argument("--depth", type=int, required=True)
    create.add_argument("--label")
    run_commands.add_parser("list")
    for name in ("status", "pause", "resume", "cancel"):
        command = run_commands.add_parser(name)
        command.add_argument("run_id")
        if name == "cancel":
            command.add_argument("--yes", action="store_true")

    target = commands.add_parser("target", help="manage individual targets")
    target_commands = target.add_subparsers(dest="target_command", required=True)
    retry = target_commands.add_parser("retry")
    retry.add_argument("run_id")
    retry.add_argument("instagram_id")
    retry.add_argument("--yes", action="store_true")

    failures = commands.add_parser("failures")
    failure_commands = failures.add_subparsers(dest="failure_command", required=True)
    failure_list = failure_commands.add_parser("list")
    failure_list.add_argument("run_id")

    workers = commands.add_parser("workers")
    worker_commands = workers.add_subparsers(dest="workers_command", required=True)
    worker_commands.add_parser("list")

    worker = commands.add_parser("worker")
    worker_commands = worker.add_subparsers(dest="worker_command", required=True)
    worker_commands.add_parser("start")

    events = commands.add_parser("events")
    event_commands = events.add_subparsers(dest="event_command", required=True)
    event_list = event_commands.add_parser("list")
    event_list.add_argument("--limit", type=int, default=50)

    commands.add_parser("metrics")

    maintenance = commands.add_parser("maintenance")
    maintenance_commands = maintenance.add_subparsers(
        dest="maintenance_command", required=True
    )
    cleanup = maintenance_commands.add_parser("cleanup")
    cleanup.add_argument("--older-than-days", type=int, required=True)
    cleanup.add_argument("--apply", action="store_true")
    cleanup.add_argument("--yes", action="store_true")

    importer = commands.add_parser("importer")
    importer_commands = importer.add_subparsers(dest="importer_command", required=True)
    importer_commands.add_parser("start")
    return parser


def _confirm(prompt: str, input_stream: TextIO, output: TextIO) -> bool:
    output.write(f"{prompt} Type 'yes' to continue: ")
    output.flush()
    return input_stream.readline().strip().lower() == "yes"


def _emit(value: Any, *, json_output: bool, output: TextIO) -> None:
    if json_output:
        output.write(json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n")
        return
    if isinstance(value, list):
        if not value:
            output.write("No records.\n")
        for item in value:
            output.write(json.dumps(item, sort_keys=True) + "\n")
    else:
        output.write(json.dumps(value, indent=2, sort_keys=True) + "\n")


def _install_stop_signals(stop_event: threading.Event) -> None:
    def stop(_signum, _frame) -> None:
        stop_event.set()

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)


def main(
    argv: Sequence[str] | None = None,
    *,
    store: CrawlerStore | None = None,
    output: TextIO = sys.stdout,
    error_output: TextIO = sys.stderr,
    input_stream: TextIO = sys.stdin,
) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        settings = CrawlerSettings.from_env(
            require_worker_credentials=args.command == "worker"
        )
        active_store = store or RedisCrawlerStore.from_url(
            settings.redis_url, settings.key_prefix
        )
        service = CrawlerService(active_store)

        if args.command == "run":
            if args.run_command == "create":
                result = service.create_run(
                    seed_ids=args.seed,
                    seed_file=args.seed_file,
                    max_depth=args.depth,
                    label=args.label,
                )
            elif args.run_command == "list":
                result = service.list_runs()
            elif args.run_command == "status":
                result = service.run_status(args.run_id)
            elif args.run_command == "pause":
                result = service.pause_run(args.run_id)
            elif args.run_command == "resume":
                result = service.resume_run(args.run_id)
            else:
                if not args.yes and not _confirm(
                    f"Cancel crawl run {args.run_id}?", input_stream, output
                ):
                    output.write("Cancelled by operator.\n")
                    return 2
                result = service.cancel_run(args.run_id)
        elif args.command == "target":
            if not args.yes and not _confirm(
                f"Retry target {args.instagram_id} in run {args.run_id}?",
                input_stream,
                output,
            ):
                output.write("Cancelled by operator.\n")
                return 2
            result = service.retry_target(args.run_id, args.instagram_id)
        elif args.command == "failures":
            result = service.failures(args.run_id)
        elif args.command == "workers":
            result = service.workers()
        elif args.command == "events":
            result = service.events(limit=args.limit)
        elif args.command == "metrics":
            result = service.metrics()
        elif args.command == "maintenance":
            retention = ArtifactRetention(active_store, settings.staging_dir)
            candidates = retention.plan(older_than_days=args.older_than_days)
            if not args.apply:
                result = {
                    "dryRun": True,
                    "candidateCount": len(candidates),
                    "bytes": sum(candidate.size for candidate in candidates),
                    "candidates": [candidate.as_dict() for candidate in candidates],
                }
            else:
                if not args.yes and not _confirm(
                    f"Delete {len(candidates)} imported crawler artifacts?",
                    input_stream,
                    output,
                ):
                    output.write("Cancelled by operator.\n")
                    return 2
                result = {"dryRun": False, **retention.apply(candidates)}
        elif args.command == "worker":
            worker = build_worker(settings, active_store)
            stop_event = threading.Event()
            _install_stop_signals(stop_event)
            worker.run_forever(stop_event)
            return 0
        else:
            coordinator = ImportCoordinator(
                store=active_store,
                staging=FileStagingStore(settings.staging_dir),
                backend=GramsleuthBackendClient(
                    settings.api_base_url, api_key=settings.api_key
                ),
                coordinator_id=f"importer-{settings.worker_id}",
                lease_seconds=settings.lease_seconds,
                retry_base_seconds=settings.retry_base_seconds,
            )
            stop_event = threading.Event()
            _install_stop_signals(stop_event)
            coordinator.run_forever(stop_event)
            return 0

        _emit(result, json_output=args.json_output, output=output)
        return 0
    except (KeyError, ValueError, RuntimeError, OSError) as error:
        error_output.write(f"error: {error}\n")
        return 1
