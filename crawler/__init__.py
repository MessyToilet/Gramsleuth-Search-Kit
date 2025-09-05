import os
from dotenv import load_dotenv

load_dotenv()

HOSTNAME = os.getenv("HOSTNAME", "")
PORT     = os.getenv("REDIS_PORT", "")
BOT_PK   = os.getenv("BOT_PK")