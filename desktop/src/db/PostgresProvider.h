#pragma once

#include "db/SqliteProvider.h"

#include <QMutex>
#include <QSemaphore>
#include <QSqlDatabase>
#include <QString>

#include <functional>

namespace gramsleuth::db {

class PostgresProvider;

class PostgresLease final
{
public:
    PostgresLease() = default;
    PostgresLease(PostgresProvider *owner, QString connectionName, QSqlDatabase database);
    ~PostgresLease();

    PostgresLease(const PostgresLease &) = delete;
    PostgresLease &operator=(const PostgresLease &) = delete;
    PostgresLease(PostgresLease &&other) noexcept;
    PostgresLease &operator=(PostgresLease &&other) noexcept;

    [[nodiscard]] QSqlDatabase &database();
    [[nodiscard]] bool isValid() const;

private:
    void release();

    PostgresProvider *m_owner = nullptr;
    QString m_connectionName;
    QSqlDatabase m_database;
};

class PostgresProvider final
{
public:
    explicit PostgresProvider(QString connectionUrl, int poolMax = 10);

    [[nodiscard]] PostgresLease checkout();
    [[nodiscard]] int poolMax() const noexcept;
    [[nodiscard]] QString redactedUrl() const;
    [[nodiscard]] static QString importLockSql();

    MigrationResult migrate(qint64 appliedAt = -1);
    void withImportLock(const std::function<void(QSqlDatabase &)> &operation);
    void withMockImportLock(const std::function<void()> &operation);

private:
    friend class PostgresLease;
    void release(QString connectionName, QSqlDatabase database);
    void configure(QSqlDatabase &database) const;
    static void executeScript(QSqlDatabase &database, const QString &sql);

    QString m_connectionUrl;
    int m_poolMax;
    QSemaphore m_slots;
    QMutex m_importMutex;
};

} // namespace gramsleuth::db
