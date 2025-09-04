from .redis import add_user, pick_user, mark_scraped,size
from scraper import scrape 
import os

class Crawler:
    def __init__(self, pk: str):
        self.pk = pk # crawlers pk number
        self.crawling = True
        self.users_scraped   = 0
        self.users_to_scrape = size()

    def crawling(self) -> bool:
        target = self.choose()

        if target is None:
            print("[!] No users to scrape")
            if (choice := input(f"[?] Restart Scraper? y/n").lower()) == 'y':
                target = self.pk
            elif choice == 'n':
                self.crawling = False
        
        
        self.scrape(target)
        mark_scraped(target)
        print(f"Scraped: {self.users_scraped}/{self.users_to_scrape}")
        return

    def choose(self) -> str:
        return pick_user()

    def scrape(self, pk: str):
        followers = scrape.fetch_followers(pk)
        following = scrape.fetch_following(pk)
        
        for user in followers:
            self.save()
            if not user["is_private"]:
                self.remember(user) 

        for user in following:
            self.save(user)
            if not user["is_private"] or pk == self.pk:
                self.remember(user)


    def remember(self, user: dict):
        """
        add scrapable user to redis
        """
    
        add_user(user["pk"])

    def save(self, user: dict):
        """
        save to neo4j
        """
        pass
    


json_files = [f for f in os.listdir("data") if f.endswith(".json")]
if json_files:
    # scrape off of scraped users
    # check if user is public or if bot is following them already
    print("[+]")
else:
    print("[!]")

    # start first scrape