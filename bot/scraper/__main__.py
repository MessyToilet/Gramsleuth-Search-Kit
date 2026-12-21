import sys
from pathlib import Path

from requests import HTTPError

from .client import RelationshipRateLimit
from .scrape import scrape


def main():
    if len(sys.argv) not in {2, 3}:
        print("Usage: python -m bot.scraper <user_id> [output_directory]")
        sys.exit(1)

    user_id = sys.argv[1]
    try:
        if len(sys.argv) == 3:
            scrape(user_id, Path(sys.argv[2]))
        else:
            scrape(user_id)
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
        sys.exit(f"Instagram rate limit ({detail}). {advice} No snapshot saved or uploaded.")


if __name__ == "__main__":
    main()
