import os

def refresh_cookies(new_cookie: str, env_file=".env"):
    lines = []
    with open(env_file) as f:
        for line in f:
            if line.startswith("INSTAGRAM_COOKIES="):
                lines.append(f"INSTAGRAM_COOKIES={new_cookie}\n")
            else:
                lines.append(line)

    with open(env_file, "w") as f:
        f.writelines(lines)

if __name__ == "__main__":
    new_cookie = input("Paste new Instagram cookie: ")
    refresh_cookies(new_cookie)
