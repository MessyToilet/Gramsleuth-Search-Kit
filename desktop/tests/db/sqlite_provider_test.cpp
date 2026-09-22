#include "db/SqliteProvider.h"

#include <QSqlQuery>
#include <QTemporaryDir>
#include <QtTest>

using namespace gramsleuth::db;

class SqliteProviderTest final : public QObject
{
    Q_OBJECT

private slots:
    void initializesStrictSchemaIdempotently();
    void rejectsChangedChecksum();
};

void SqliteProviderTest::initializesStrictSchemaIdempotently()
{
    QTemporaryDir directory;
    SqliteProvider provider(directory.filePath(QStringLiteral("gramsleuth.sqlite")));
    provider.open();
    QCOMPARE(provider.migrate(10).applied, QStringList{QStringLiteral("001_initial")});
    QCOMPARE(provider.migrate(20).skipped, QStringList{QStringLiteral("001_initial")});

    QSqlQuery foreignKeys(provider.database());
    QVERIFY(foreignKeys.exec(QStringLiteral("PRAGMA foreign_keys")));
    QVERIFY(foreignKeys.next());
    QCOMPARE(foreignKeys.value(0).toInt(), 1);

    QSqlQuery tables(provider.database());
    QVERIFY(tables.exec(QStringLiteral(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")));
    QVERIFY(tables.next());
    QCOMPARE(tables.value(0).toInt(), 5);
}

void SqliteProviderTest::rejectsChangedChecksum()
{
    QTemporaryDir directory;
    SqliteProvider provider(directory.filePath(QStringLiteral("tampered.sqlite")));
    provider.open();
    provider.migrate(10);
    QSqlQuery tamper(provider.database());
    QVERIFY(tamper.exec(QStringLiteral(
        "UPDATE schema_migrations SET checksum = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'")));
    QVERIFY_THROWS_EXCEPTION(std::runtime_error, provider.migrate(20));
}

QTEST_MAIN(SqliteProviderTest)
#include "sqlite_provider_test.moc"
