from .crawl import Crawler
from crawler import BOT_PK

def main():
    crawler = Crawler(BOT_PK)
    
    while crawler.crawling():
        print('[+] Scraping...')
        
    return 

if __name__ == "__main__":
    main()