import crawler
import redis
import json

r = redis.Redis(host=crawler.HOSTNAME, port=crawler.PORT, db=0, decode_responses=True)

def get_size() -> int:
    return r.dbsize()

def get_users_scraped() -> int:
    return r.scard("users:scraped")

def get_scrapable_users() -> int:
    return r.scard("users:available")

def add_user(user: dict):
    pk = user["pk"]
    if not r.sismember("users:scraped", pk):
        r.sadd("users:available", pk)

    '''
    save users and their own followers/ following list
    this way we can target specific circles
    '''

def pick_user() -> str | None:
    pk = r.spop("users:available")  # remove from available set
    return pk if pk else None

def mark_scraped(pk: str):
    r.sadd("users:scraped", pk)

def delete_user(pk: str):
    r.srem("user:pk", pk)
    r.delete(f"user:{pk}")
    return


