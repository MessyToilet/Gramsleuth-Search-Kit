import crawler
import redis
import json

r = redis.Redis(host=crawler.HOSTNAME, port=crawler.PORT, db=0, decode_responses=True)

def size() -> int:
    return r.dbsize()

def add_user(user: dict):
    pk = user["pk"]
    if not r.sismeber("users:scraped", pk):
        r.sadd("users:available", pk)

def pick_user() -> str | None:
    pk = r.spop("users:available")  # remove from available set
    return pk.decode("utf-8") if pk else None

def mark_scraped(pk: str):
    r.sadd("users:scraped", pk)

def delete_user(pk: str):
    r.srem("user:pk", pk)
    r.delete(f"user:{pk}")
    return


