#include "db/SqliteProvider.h"

#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QSqlError>
#include <QSqlQuery>
#include <QUuid>

#include <stdexcept>

namespace gramsleuth::db {
namespace {

[[noreturn]] void databaseError(const QString &message)
{
    throw std::runtime_error(message.toStdString());
}

QByteArray migrationContents()
{
    QFile file(QStringLiteral(":/gramsleuth/db/001_initial.sql"));
    if (!file.open(QIODevice::ReadOnly)) {
        databaseError(QStringLiteral("Unable to open embedded baseline migration."));
    }
    return file.readAll();
}

} // namespace

SqliteProvider::SqliteProvider(QString databasePath)
    : m_databasePath(std::move(databasePath)),
      m_connectionName(QStringLiteral("gramsleuth-sqlite-%1")
                           .arg(QUuid::createUuid().toString(QUuid::WithoutBraces)))
{
}

SqliteProvider::~SqliteProvider()
{
    close();
}

void SqliteProvider::open()
{
    if (isOpen()) {
        return;
    }
    if (m_databasePath.trimmed().isEmpty()) {
        databaseError(QStringLiteral("SQLite database path must not be empty."));
    }

    const QFileInfo info(m_databasePath);
    if (!info.absoluteDir().exists() && !info.absoluteDir().mkpath(QStringLiteral("."))) {
        databaseError(QStringLiteral("Unable to create SQLite database directory."));
    }
    m_database = QSqlDatabase::addDatabase(QStringLiteral("QSQLITE"), m_connectionName);
    m_database.setDatabaseName(m_databasePath);
    m_database.setConnectOptions(QStringLiteral("QSQLITE_BUSY_TIMEOUT=5000"));
    if (!m_database.open()) {
        databaseError(QStringLiteral("Unable to open SQLite database: %1")
                          .arg(m_database.lastError().text()));
    }

    QSqlQuery query(m_database);
    if (!query.exec(QStringLiteral("PRAGMA foreign_keys = ON"))) {
        databaseError(query.lastError().text());
    }
    if (!query.exec(QStringLiteral("PRAGMA busy_timeout = 5000"))) {
        databaseError(query.lastError().text());
    }
    if (!query.exec(QStringLiteral("SELECT sqlite_version()")) || !query.next()) {
        databaseError(QStringLiteral("Unable to determine SQLite version."));
    }
    const auto parts = query.value(0).toString().split(QLatin1Char('.'));
    const int major = parts.value(0).toInt();
    const int minor = parts.value(1).toInt();
    if (major < 3 || (major == 3 && minor < 37)) {
        databaseError(QStringLiteral("SQLite 3.37 or newer is required for STRICT tables."));
    }
    verifyIntegrity();
}

void SqliteProvider::close()
{
    if (!m_database.isValid()) {
        return;
    }
    m_database.close();
    m_database = {};
    QSqlDatabase::removeDatabase(m_connectionName);
}

bool SqliteProvider::isOpen() const
{
    return m_database.isValid() && m_database.isOpen();
}

QString SqliteProvider::databasePath() const
{
    return m_databasePath;
}

QString SqliteProvider::connectionName() const
{
    return m_connectionName;
}

QSqlDatabase SqliteProvider::database() const
{
    return m_database;
}

MigrationResult SqliteProvider::migrate(qint64 appliedAt)
{
    if (!isOpen()) {
        databaseError(QStringLiteral("SQLite database is not open."));
    }
    const QByteArray contents = migrationContents();
    const QString checksum = QString::fromLatin1(
        QCryptographicHash::hash(contents, QCryptographicHash::Sha256).toHex());
    constexpr auto version = "001_initial";

    QSqlQuery exists(m_database);
    if (!exists.exec(QStringLiteral(
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'"))) {
        databaseError(exists.lastError().text());
    }
    const bool hasMigrationTable = exists.next();
    if (hasMigrationTable) {
        QSqlQuery applied(m_database);
        applied.prepare(QStringLiteral("SELECT checksum FROM schema_migrations WHERE version = ?"));
        applied.addBindValue(QString::fromLatin1(version));
        if (!applied.exec()) {
            databaseError(applied.lastError().text());
        }
        if (applied.next()) {
            if (applied.value(0).toString() != checksum) {
                databaseError(QStringLiteral("Migration 001_initial changed after it was applied."));
            }
            return {{}, {QString::fromLatin1(version)}};
        }
    }

    if (!m_database.transaction()) {
        databaseError(m_database.lastError().text());
    }
    try {
        executeScript(m_database, QString::fromUtf8(contents));
        QSqlQuery record(m_database);
        record.prepare(QStringLiteral(
            "INSERT INTO schema_migrations(version, checksum, applied_at) VALUES (?, ?, ?)"));
        record.addBindValue(QString::fromLatin1(version));
        record.addBindValue(checksum);
        record.addBindValue(appliedAt >= 0 ? appliedAt : QDateTime::currentMSecsSinceEpoch());
        if (!record.exec()) {
            databaseError(record.lastError().text());
        }
        if (!m_database.commit()) {
            databaseError(m_database.lastError().text());
        }
    } catch (...) {
        m_database.rollback();
        throw;
    }
    return {{QString::fromLatin1(version)}, {}};
}

void SqliteProvider::verifyIntegrity() const
{
    QSqlQuery query(m_database);
    if (!query.exec(QStringLiteral("PRAGMA integrity_check")) || !query.next()
        || query.value(0).toString() != QStringLiteral("ok")) {
        databaseError(QStringLiteral("SQLite integrity check failed."));
    }
}

void SqliteProvider::executeScript(QSqlDatabase &database, const QString &sql)
{
    const auto statements = sql.split(QLatin1Char(';'), Qt::SkipEmptyParts);
    for (const QString &statement : statements) {
        if (statement.trimmed().isEmpty()) {
            continue;
        }
        QSqlQuery query(database);
        if (!query.exec(statement)) {
            databaseError(QStringLiteral("Migration statement failed: %1")
                              .arg(query.lastError().text()));
        }
    }
}

} // namespace gramsleuth::db
