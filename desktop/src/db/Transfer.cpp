#include "db/Transfer.h"

#include "db/PostgresProvider.h"

#include <QFileInfo>
#include <QSqlError>
#include <QSqlQuery>
#include <QSqlRecord>
#include <QUuid>

#include <stdexcept>

namespace gramsleuth::db {
namespace {

[[noreturn]] void sqlError(const QSqlQuery &query)
{
    throw std::runtime_error(query.lastError().text().toStdString());
}

class ReadOnlySqlite final
{
public:
    explicit ReadOnlySqlite(const QString &path)
        : m_name(QStringLiteral("gramsleuth-transfer-%1")
                     .arg(QUuid::createUuid().toString(QUuid::WithoutBraces)))
    {
        if (!QFileInfo::exists(path)) throw std::invalid_argument("SQLite source does not exist");
        m_database = QSqlDatabase::addDatabase(QStringLiteral("QSQLITE"), m_name);
        m_database.setDatabaseName(QFileInfo(path).absoluteFilePath());
        m_database.setConnectOptions(QStringLiteral("QSQLITE_OPEN_READONLY"));
        if (!m_database.open()) {
            const QString error = m_database.lastError().text();
            m_database = {};
            QSqlDatabase::removeDatabase(m_name);
            throw std::runtime_error(error.toStdString());
        }
        QSqlQuery foreignKeys(m_database);
        if (!foreignKeys.exec(QStringLiteral("PRAGMA foreign_key_check"))) sqlError(foreignKeys);
        if (foreignKeys.next()) throw std::runtime_error("SQLite source failed foreign_key_check");
    }

    ~ReadOnlySqlite()
    {
        m_database.close();
        m_database = {};
        QSqlDatabase::removeDatabase(m_name);
    }

    QSqlDatabase &database() { return m_database; }

private:
    QString m_name;
    QSqlDatabase m_database;
};

int count(QSqlDatabase &database, const QString &table)
{
    QSqlQuery query(database);
    if (!query.exec(QStringLiteral("SELECT COUNT(*) FROM %1").arg(table)) || !query.next()) {
        sqlError(query);
    }
    return query.value(0).toInt();
}

void prepareOrThrow(QSqlQuery &query, const QString &sql)
{
    if (!query.prepare(sql)) sqlError(query);
}

int copyRows(QSqlDatabase &source, QSqlDatabase &target, const QString &selectSql,
             const QString &insertSql)
{
    QSqlQuery input(source);
    if (!input.exec(selectSql)) sqlError(input);
    QSqlQuery output(target);
    int rows = 0;
    while (input.next()) {
        output.clear();
        prepareOrThrow(output, insertSql);
        for (int column = 0; column < input.record().count(); ++column) {
            output.addBindValue(input.value(column));
        }
        if (!output.exec()) sqlError(output);
        ++rows;
    }
    return rows;
}

TransferReport inspect(QSqlDatabase &database)
{
    return {count(database, QStringLiteral("users")),
            count(database, QStringLiteral("follow_periods")),
            count(database, QStringLiteral("snapshot_imports")),
            count(database, QStringLiteral("import_state"))};
}

} // namespace

Transfer::Transfer(PostgresProvider &target) : m_target(target) {}

TransferReport Transfer::inspectSqlite(const QString &sourcePath)
{
    ReadOnlySqlite source(sourcePath);
    return inspect(source.database());
}

TransferReport Transfer::transferSqlite(const QString &sourcePath)
{
    ReadOnlySqlite source(sourcePath);
    TransferReport report;
    m_target.withImportLock([&](QSqlDatabase &target) {
        const auto targetCounts = inspect(target);
        if (targetCounts.users || targetCounts.periods || targetCounts.imports || targetCounts.stateRows) {
            throw std::runtime_error("PostgreSQL transfer target must be empty");
        }
        auto &sourceDatabase = source.database();
        report.users = copyRows(sourceDatabase, target,
            QStringLiteral("SELECT id, username, name, metadata, first_seen_at, last_seen_at, updated_at FROM users ORDER BY id"),
            QStringLiteral("INSERT INTO users(id, username, name, metadata, first_seen_at, last_seen_at, updated_at) "
                           "VALUES (?, ?, ?, CAST(? AS jsonb), ?, ?, ?)"));
        report.periods = copyRows(sourceDatabase, target,
            QStringLiteral("SELECT period_id, follower_id, followed_id, first_seen_at, last_seen_at, ended_at "
                           "FROM follow_periods ORDER BY period_id"),
            QStringLiteral("INSERT INTO follow_periods(period_id, follower_id, followed_id, first_seen_at, last_seen_at, ended_at) "
                           "VALUES (?, ?, ?, ?, ?, ?)"));
        report.imports = copyRows(sourceDatabase, target,
            QStringLiteral("SELECT import_id, payload_hash, subject_id, direction, snapshot_at, imported_at "
                           "FROM snapshot_imports ORDER BY snapshot_at"),
            QStringLiteral("INSERT INTO snapshot_imports(import_id, payload_hash, subject_id, direction, snapshot_at, imported_at) "
                           "VALUES (?, ?, ?, ?, ?, ?)"));
        report.stateRows = copyRows(sourceDatabase, target,
            QStringLiteral("SELECT singleton, last_snapshot_at FROM import_state"),
            QStringLiteral("INSERT INTO import_state(singleton, last_snapshot_at) VALUES (?, ?)"));
        QSqlQuery sequence(target);
        if (!sequence.exec(QStringLiteral(
            "SELECT setval(pg_get_serial_sequence('follow_periods','period_id'), "
            "COALESCE((SELECT MAX(period_id) FROM follow_periods), 1), "
            "EXISTS (SELECT 1 FROM follow_periods))"))) sqlError(sequence);
    });
    return report;
}

} // namespace gramsleuth::db
