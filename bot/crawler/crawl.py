from .redis import add_user, pick_user, mark_scraped, get_scrapable_users, get_users_scraped
from scraper import scrape 
import os

class Crawler:
    def __init__(self, pk: str):
        print(f"[+] Starting Crawler")
        self.pk = pk # crawlers pk number
        self.is_crawling = True
        print(f"[+] Crawler instagram ID #: {self.pk}")
        print(f"[+] {get_scrapable_users()} possible targets!")

    def crawling(self) -> bool:
        target = self.choose()

        if target is None:
            print("[!] No users to scrape")
            if (choice := input(f"[?] Restart Scraper? y/n ").lower()) == 'y':
                target = self.pk
            elif choice == 'n':
                self.is_crawling = False
        
        
        self.scrape(target)
        mark_scraped(target)

        print(f"[+] Scraped: {get_users_scraped()}/{get_scrapable_users()}")
        return self.is_crawling

    def choose(self) -> str:
        return pick_user()

    def scrape(self, pk: str):
        """
        scrape inner circle -> scrape your direct followers/ following
        """
        followers = scrape.fetch_followers(pk)
        following = scrape.fetch_following(pk)
        
        for user in followers["users"]:
            self.save(user)
            if not user["is_private"]:
                self.remember(user) 

        for user in following["users"]:
            self.save(user)
            if not user["is_private"] or pk == self.pk:
                self.remember(user)

    def scrape_from_list(self):
        try:
            with open("scrape_list.txt", "w"):
                pass 
        except: 
            print("no list found") 


    def remember(self, user: dict):
        """
        add scrapable user to redis
        """
    
        add_user(user)

    def save(self, user: dict):
        """
        save to neo4j
        use user:found to tag users added to neo4j
        """
        pass
    