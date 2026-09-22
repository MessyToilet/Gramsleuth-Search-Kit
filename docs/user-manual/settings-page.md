# Settings — Database Connections

Gramsleuth supports up to eight named database connections. A connection is
either a local SQLite file or a remote PostgreSQL database. Exactly one is
active at a time.

## Add a SQLite Connection

1. Open **Settings** and choose **Add connection**.
2. Select **SQLite** and enter a unique display name.
3. Choose a writable `.sqlite` file path.
4. Save, test, and select **Set active**.

Opening a SQLite connection verifies database integrity and applies pending
checksummed migrations. A migration that changed after it was applied is
rejected instead of being run again.

## Add a PostgreSQL Connection

1. Choose **PostgreSQL** and enter a unique display name.
2. Enter a URL such as `postgresql://user:password@db.example/gramsleuth`.
3. Set the pool maximum from 1 through 50; the default is 10.
4. Save, test, and select **Set active**.

The URL must include a PostgreSQL scheme, host, and database name. Gramsleuth
shows passwords as `REDACTED` in connection lists and diagnostics. Do not paste
a real credential into an issue, screenshot, or log.

## Switch or Remove

Selecting **Set active** affects the next data request without restarting the
application. Requests already running finish against the connection on which
they started. Gramsleuth never writes to two providers at once.

Removing the active connection selects the first remaining entry. If no
connection remains, data actions report that an active database must be
configured.

## Health and Diagnostics

Connection health is reported as **unknown**, **healthy**, or **unhealthy**.
Diagnostics may include the provider, redacted endpoint, and request UUID.
Use the request UUID to correlate a UI failure with logs without exposing a
password.

For schema and temporal behavior, see
[Data-layer architecture](../architecture/data-model.md). For the asynchronous
API contract, see [IDataService](../api/data-service.md).
