#include "db/PostgresProvider.h"

#include <QCryptographicHash>
#include <QDateTime>
#include <QFile>
#include <QMutexLocker>
#include <QSqlError>
#include <QSqlQuery>
#include <QUrl>
#include <QUuid>

#include <stdexcept>
#include <utility>

namespace gramsleuth::db {
namespace {

[[noreturn]] void postgresError(const QString &message)
{
    throw std::runtime_error(message.toStdString());
}

QByteArray migrationContents()
{
    QFile file(QStringLiteral(":/gramsleuth/db/001_initial_postgresql.sql"));
    if (!file.open(QIODevice::ReadOnly)) {
        postgresError(QStringLiteral("Unable to open embedded PostgreSQL migration."));
    }
    return file.readAll();
}

int validatedPoolSize(const int poolMax)
{
    if (poolMax < 1 || poolMax > 50) {
        throw std::invalid_argument("PostgreSQL pool size must be between 1 and 50");
    }
    return poolMax;
}

} // namespace

PostgresLease::PostgresLease(PostgresProvider *owner, QString connectionName,
                             QSqlDatabase database)
    : m_owner(owner), m_connectionName(std::move(connectionName)), m_database(std::move(database))
{
}

PostgresLease::~PostgresLease()
{
    release();
}

PostgresLease::PostgresLease(PostgresLease &&other) noexcept
    : m_owner(std::exchange(other.m_owner, nullptr)),
      m_connectionName(std::move(other.m_connectionName)),
      m_database(std::move(other.m_database))
{
}

PostgresLease &PostgresLease::operator=(PostgresLease &&other) noexcept
{
    if (this != &other) {
        release();
        m_owner = std::exchange(other.m_owner, nullptr);
        m_connectionName = std::move(other.m_connectionName);
        m_database = std::move(other.m_database);
    }
    return *this;
}

QSqlDatabase &PostgresLease::database()
{
    return m_database;
}

bool PostgresLease::isValid() const
{
    return m_owner && m_database.isValid() && m_database.isOpen();
}

void PostgresLease::release()
{
    if (m_owner) {
        auto *owner = std::exchange(m_owner, nullptr);
        owner->release(std::move(m_connectionName), std::move(m_database));
    }
}

PostgresProvider::PostgresProvider(QString connectionUrl, const int poolMax)
    : m_connectionUrl(std::move(connectionUrl)),
      m_poolMax(validatedPoolSize(poolMax)),
      m_slots(m_poolMax)
{
    const QUrl url(m_connectionUrl, QUrl::StrictMode);
    if (!url.isValid() || (url.scheme() != QStringLiteral("postgresql")
                           && url.scheme() != QStringLiteral("postgres"))
        || url.host().isEmpty() || url.path().size() <= 1) {
        throw std::invalid_argument("PostgreSQL URL must include scheme, host, and database");
    }
}

PostgresLease PostgresProvider::checkout()
{
    m_slots.acquire();
    const QString name = QStringLiteral("gramsleuth-postgres-%1")
                             .arg(QUuid::createUuid().toString(QUuid::WithoutBraces));
    QSqlDatabase database = QSqlDatabase::addDatabase(QStringLiteral("QPSQL"), name);
    try {
        configure(database);
        if (!database.open()) {
            postgresError(QStringLiteral("Unable to connect to PostgreSQL: %1")
                              .arg(database.lastError().databaseText()));
        }
        return {this, name, database};
    } catch (...) {
        database = {};
        QSqlDatabase::removeDatabase(name);
        m_slots.release();
        throw;
    }
}

int PostgresProvider::poolMax() const noexcept
{
    return m_poolMax;
}

QString PostgresProvider::redactedUrl() const
{
    QUrl url(m_connectionUrl);
    if (!url.password().isEmpty()) {
        url.setPassword(QStringLiteral("REDACTED"));
    }
    return url.toDisplayString(QUrl::DecodeReserved);
}

QString PostgresProvider::importLockSql()
{
    return QStringLiteral("SELECT singleton FROM import_lock WHERE singleton = 1 FOR UPDATE");
}

MigrationResult PostgresProvider::migrate(qint64 appliedAt)
{
    auto lease = checkout();
    auto &database = lease.database();
    QSqlQuery lock(database);
    if (!lock.exec(QStringLiteral("SELECT pg_advisory_lock(hashtext('gramsleuth_schema_migrations'))"))) {
        postgresError(lock.lastError().databaseText());
    }
    struct Unlocker {
        QSqlDatabase &database;
        ~Unlocker()
        {
            QSqlQuery unlock(database);
            unlock.exec(QStringLiteral("SELECT pg_advisory_unlock(hashtext('gramsleuth_schema_migrations'))"));
        }
    } unlocker{database};

    const QByteArray contents = migrationContents();
    const QString checksum = QString::fromLatin1(
        QCryptographicHash::hash(contents, QCryptographicHash::Sha256).toHex());
    QSqlQuery exists(database);
    if (!exists.exec(QStringLiteral(
            "SELECT to_regclass('public.schema_migrations') IS NOT NULL")) || !exists.next()) {
        postgresError(exists.lastError().databaseText());
    }
    if (exists.value(0).toBool()) {
        QSqlQuery applied(database);
        applied.prepare(QStringLiteral("SELECT checksum FROM schema_migrations WHERE version = ?"));
        applied.addBindValue(QStringLiteral("001_initial"));
        if (!applied.exec()) {
            postgresError(applied.lastError().databaseText());
        }
        if (applied.next()) {
            if (applied.value(0).toString() != checksum) {
                postgresError(QStringLiteral("Migration 001_initial changed after it was applied."));
            }
            return {{}, {QStringLiteral("001_initial")}};
        }
    }

    if (!database.transaction()) {
        postgresError(database.lastError().databaseText());
    }
    try {
        executeScript(database, QString::fromUtf8(contents));
        QSqlQuery record(database);
        record.prepare(QStringLiteral(
            "INSERT INTO schema_migrations(version, checksum, applied_at) VALUES (?, ?, ?)"));
        record.addBindValue(QStringLiteral("001_initial"));
        record.addBindValue(checksum);
        record.addBindValue(appliedAt >= 0 ? appliedAt : QDateTime::currentMSecsSinceEpoch());
        if (!record.exec() || !database.commit()) {
            postgresError(record.lastError().databaseText());
        }
    } catch (...) {
        database.rollback();
        throw;
    }
    return {{QStringLiteral("001_initial")}, {}};
}

void PostgresProvider::withImportLock(const std::function<void(QSqlDatabase &)> &operation)
{
    QMutexLocker localLock(&m_importMutex);
    auto lease = checkout();
    auto &database = lease.database();
    if (!database.transaction()) {
        postgresError(database.lastError().databaseText());
    }
    try {
        QSqlQuery lock(database);
        if (!lock.exec(importLockSql()) || !lock.next()) {
            postgresError(lock.lastError().databaseText());
        }
        operation(database);
        if (!database.commit()) {
            postgresError(database.lastError().databaseText());
        }
    } catch (...) {
        database.rollback();
        throw;
    }
}

void PostgresProvider::withMockImportLock(const std::function<void()> &operation)
{
    QMutexLocker lock(&m_importMutex);
    operation();
}

void PostgresProvider::release(QString connectionName, QSqlDatabase database)
{
    database.close();
    database = {};
    QSqlDatabase::removeDatabase(connectionName);
    m_slots.release();
}

void PostgresProvider::configure(QSqlDatabase &database) const
{
    const QUrl url(m_connectionUrl);
    database.setHostName(url.host());
    database.setPort(url.port(5432));
    database.setDatabaseName(url.path().mid(1));
    database.setUserName(QUrl::fromPercentEncoding(url.userName().toUtf8()));
    database.setPassword(QUrl::fromPercentEncoding(url.password().toUtf8()));
    if (url.hasQuery()) {
        database.setConnectOptions(url.query(QUrl::FullyDecoded).replace(QLatin1Char('&'), QLatin1Char(';')));
    }
}

void PostgresProvider::executeScript(QSqlDatabase &database, const QString &sql)
{
    for (const QString &statement : sql.split(QLatin1Char(';'), Qt::SkipEmptyParts)) {
        if (statement.trimmed().isEmpty()) {
            continue;
        }
        QSqlQuery query(database);
        if (!query.exec(statement)) {
            postgresError(query.lastError().databaseText());
        }
    }
}

} // namespace gramsleuth::db
