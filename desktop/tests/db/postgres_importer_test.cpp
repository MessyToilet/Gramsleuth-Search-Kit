#include "db/PostgresImporter.h"
#include "db/PostgresProvider.h"

#include <QtTest>

using namespace gramsleuth;

class PostgresImporterTest final : public QObject
{
    Q_OBJECT

private slots:
    void contractUsesRowLockAndBoundedTemporaryClosureSet();
};

void PostgresImporterTest::contractUsesRowLockAndBoundedTemporaryClosureSet()
{
    QCOMPARE(db::PostgresImporter::serializationSql(),
             QStringLiteral("SELECT singleton FROM import_lock WHERE singleton = 1 FOR UPDATE"));
    QVERIFY(db::PostgresImporter::closureStrategy().contains(QStringLiteral("temporary table")));
}

QTEST_GUILESS_MAIN(PostgresImporterTest)
#include "postgres_importer_test.moc"
