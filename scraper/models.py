from dataclasses import dataclass
from typing import Literal

@dataclass
class User:
    id: str
    username: str

@dataclass
class Relationship:
    src: str
    dst: str
    type: Literal["follows", "followed_by"]
