#pragma once

#include <QSqlDatabase>
#include <QStringList>

namespace gramsleuth::db {

struct MigrationResult {
    QStringList applied;
    QStringList skipped;
};

class SqliteProvider final
{
public:
    explicit SqliteProvider(QString databasePath);
    ~SqliteProvider();

    SqliteProvider(const SqliteProvider &) = delete;
    SqliteProvider &operator=(const SqliteProvider &) = delete;

    void open();
    void close();
    [[nodiscard]] bool isOpen() const;
    [[nodiscard]] QString databasePath() const;
    [[nodiscard]] QString connectionName() const;
    [[nodiscard]] QSqlDatabase database() const;

    MigrationResult migrate(qint64 appliedAt = -1);
    void verifyIntegrity() const;

private:
    static void executeScript(QSqlDatabase &database, const QString &sql);

    QString m_databasePath;
    QString m_connectionName;
    QSqlDatabase m_database;
};

} // namespace gramsleuth::db
