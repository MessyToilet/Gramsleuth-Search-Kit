#include "db/SqliteProvider.h"
#include "db/Transfer.h"

#include <QFile>
#include <QSqlQuery>
#include <QTemporaryDir>
#include <QtTest>

using namespace gramsleuth;

class TransferTest final : public QObject
{
    Q_OBJECT

private slots:
    void inspectsReadOnlySource();
    void rejectsForeignKeyCorruption();
};

void TransferTest::inspectsReadOnlySource()
{
    QTemporaryDir directory;
    const QString path = directory.filePath(QStringLiteral("source.sqlite"));
    {
        db::SqliteProvider provider(path);
        provider.open();
        provider.migrate(1);
        QSqlQuery insert(provider.database());
        QVERIFY(insert.exec(QStringLiteral(
            "INSERT INTO users(id, username, name, metadata, first_seen_at, last_seen_at, updated_at) "
            "VALUES ('100', 'subject', NULL, NULL, 1, 1, 1)")));
    }
    const auto report = db::Transfer::inspectSqlite(path);
    QCOMPARE(report.users, 1);
    QCOMPARE(report.periods, 0);
    QCOMPARE(report.imports, 0);
    QCOMPARE(report.stateRows, 0);
}

void TransferTest::rejectsForeignKeyCorruption()
{
    QTemporaryDir directory;
    const QString path = directory.filePath(QStringLiteral("corrupt.sqlite"));
    {
        db::SqliteProvider provider(path);
        provider.open();
        provider.migrate(1);
        QSqlQuery query(provider.database());
        QVERIFY(query.exec(QStringLiteral("PRAGMA foreign_keys = OFF")));
        QVERIFY(query.exec(QStringLiteral(
            "INSERT INTO follow_periods(follower_id, followed_id, first_seen_at, last_seen_at) "
            "VALUES ('100', '200', 1, 1)")));
    }
    QVERIFY_THROWS_EXCEPTION(std::runtime_error, db::Transfer::inspectSqlite(path));
}

QTEST_GUILESS_MAIN(TransferTest)
#include "transfer_test.moc"
