import argparse
from pathlib import Path

from requests import HTTPError

from .client import RelationshipRateLimit
from .scrape import scrape


def main():
    parser = argparse.ArgumentParser(description="Resume a relationship snapshot")
    parser.add_argument("user_id")
    parser.add_argument("output_directory", nargs="?", type=Path)
    parser.add_argument("--direction", choices=("followers", "following", "both"), default="both")
    parser.add_argument("--fresh", action="store_true", help="Discard saved progress first")
    args = parser.parse_args()
    options = {"direction": args.direction, "fresh": args.fresh}
    if args.output_directory:
        options["output_dir"] = args.output_directory
    try:
        scrape(args.user_id, **options)
    except HTTPError as error:
        if error.response is None or error.response.status_code != 429:
            raise
        delay = error.response.headers.get("Retry-After", "").strip()
        if delay.isdecimal():
            advice = f"Wait at least {delay} seconds before retrying."
        elif delay:
            advice = f"Retry after {delay}."
        else:
            advice = "No retry time supplied. Pause requests and try again later."
        detail = str(error) if isinstance(error, RelationshipRateLimit) else "HTTP 429"
        raise SystemExit(f"Instagram rate limit ({detail}). {advice} No complete snapshot published.")


if __name__ == "__main__":
    main()
