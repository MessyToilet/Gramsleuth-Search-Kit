from .models import User

def parse_users(raw_json: dict) -> list[User]:
    return [
        User(id=str(u["pk"]), username=u["username"])
        for u in raw_json.get("users", [])
    ]
