import sys
from pathlib import Path

from .scrape import scrape


def main():
    if len(sys.argv) not in {2, 3}:
        print("Usage: python -m bot.scraper <user_id> [output_directory]")
        sys.exit(1)

    user_id = sys.argv[1]
    if len(sys.argv) == 3:
        scrape(user_id, Path(sys.argv[2]))
    else:
        scrape(user_id)


if __name__ == "__main__":
    main()
