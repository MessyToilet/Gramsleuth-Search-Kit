Note that "Usage.md" was renamed to README.md and moved to scraper/

the purpose of crawler is to create an object tied to a bot, which can accept and perform actions given by C2 or admin panel

crawler will use a redis database to store users seen for possible recursive scrapping, with support for specific recursive depth

crawler will also take list input of instagram IDs, with plans to support username input if a way to pull IDs from usernames exists

crawler should automatically import scrapped json data to the db used.

crawler should support the use of proxies and such.

the goal is to have mutliple crawlers running, all contributing to the same db, controlled by a cli C2 and later on a "admin panel" on the site.

crawler/ should have a README.md with instuctions on how to set up and opperate the bot.

update the handoff and make git commits for every milestone with passing tests; work should be done on a seperate branch named either dev/"task" or fix/"problem".  

UNRELATED TASKS:
front end html renders improperly when a different aspect ratio is used. 
make it so it scales with aspect ratio size rather than having html rendered off screen; support for mobile view is not needed.