import sys
from .scrape import scrape

def main():
    if len(sys.argv) != 3:
        print("Usage: python scrape.py <user_id> <followers|following>")
        sys.exit(1)

    user_id = sys.argv[1]
    relationship = sys.argv[2]
    scrape(user_id, relationship)


if __name__ == "__main__":
    main()