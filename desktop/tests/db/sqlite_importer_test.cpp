#include "db/SqliteImporter.h"
#include "db/SqliteProvider.h"
#include "db/Validator.h"

#include <QFile>
#include <QSqlQuery>
#include <QTemporaryDir>
#include <QtTest>

#include <memory>

using namespace gramsleuth;

class SqliteImporterTest final : public QObject
{
    Q_OBJECT

private slots:
    void init();
    void cleanup();
    void importsLifecycleReplayAndUsernameTransfer();
    void rejectsStaleAndConflictingImportsWithoutPartialWrites();

private:
    core::Snapshot makeSnapshot(const QString &importId, qint64 at,
                                const QStringList &following, const QStringList &followers) const;
    int scalar(const QString &sql) const;

    QTemporaryDir m_directory;
    std::unique_ptr<db::SqliteProvider> m_provider;
    std::unique_ptr<db::SqliteImporter> m_importer;
};

void SqliteImporterTest::init()
{
    QVERIFY(m_directory.isValid());
    const QString databasePath = m_directory.filePath(QStringLiteral("import.sqlite"));
    QFile::remove(databasePath);
    m_provider = std::make_unique<db::SqliteProvider>(databasePath);
    m_provider->open();
    m_provider->migrate(1);
    m_importer = std::make_unique<db::SqliteImporter>(m_provider->database());
}

void SqliteImporterTest::cleanup()
{
    m_importer.reset();
    m_provider.reset();
}

core::Snapshot SqliteImporterTest::makeSnapshot(const QString &importId, const qint64 at,
                                                const QStringList &following,
                                                const QStringList &followers) const
{
    core::Snapshot result;
    result.importId = importId;
    result.snapshotAt = at;
    result.subject = {QStringLiteral("100"), QStringLiteral("subject"), QStringLiteral("Subject")};
    for (const auto &id : following) {
        result.following.users.append({id, QStringLiteral("user") + id, QStringLiteral("User ") + id});
    }
    for (const auto &id : followers) {
        result.followers.users.append({id, QStringLiteral("user") + id, QStringLiteral("User ") + id});
    }
    return result;
}

int SqliteImporterTest::scalar(const QString &sql) const
{
    QSqlQuery query(m_provider->database());
    if (!query.exec(sql) || !query.next()) return -1;
    return query.value(0).toInt();
}

void SqliteImporterTest::importsLifecycleReplayAndUsernameTransfer()
{
    const auto first = makeSnapshot(QStringLiteral("first"), 100, {QStringLiteral("200")},
                                    {QStringLiteral("300")});
    const auto imported = m_importer->importSnapshot(first, 101);
    QVERIFY(!imported.replayed);
    QCOMPARE(imported.usersUpserted, 3);
    QCOMPARE(imported.periodsStarted, 2);
    QCOMPARE(scalar(QStringLiteral("SELECT COUNT(*) FROM follow_periods WHERE ended_at IS NULL")), 2);

    const auto replay = m_importer->importSnapshot(first, 102);
    QVERIFY(replay.replayed);
    QCOMPARE(replay.periodsStarted, 0);

    const auto second = makeSnapshot(QStringLiteral("second"), 200, {}, {QStringLiteral("200")});
    const auto changed = m_importer->importSnapshot(second, 201);
    QCOMPARE(changed.periodsStarted, 1);
    QCOMPARE(changed.periodsEnded, 2);
    QCOMPARE(scalar(QStringLiteral("SELECT COUNT(*) FROM follow_periods WHERE ended_at IS NULL")), 1);

    auto transfer = makeSnapshot(QStringLiteral("transfer"), 300, {QStringLiteral("400")}, {});
    transfer.following.users[0].username = QStringLiteral("user200");
    m_importer->importSnapshot(transfer, 301);
    QSqlQuery owners(m_provider->database());
    QVERIFY(owners.exec(QStringLiteral(
        "SELECT COUNT(*) FROM users WHERE username = 'user200' COLLATE NOCASE AND id = '400'")));
    QVERIFY(owners.next());
    QCOMPARE(owners.value(0).toInt(), 1);
}

void SqliteImporterTest::rejectsStaleAndConflictingImportsWithoutPartialWrites()
{
    const auto first = makeSnapshot(QStringLiteral("stable"), 100, {QStringLiteral("200")}, {});
    m_importer->importSnapshot(first, 101);
    QVERIFY_THROWS_EXCEPTION(db::SnapshotValidationError,
        m_importer->importSnapshot(makeSnapshot(QStringLiteral("stale"), 90, {}, {}), 102));
    QVERIFY_THROWS_EXCEPTION(db::SnapshotValidationError,
        m_importer->importSnapshot(makeSnapshot(QStringLiteral("stable"), 200, {}, {}), 103));
    QCOMPARE(scalar(QStringLiteral("SELECT COUNT(*) FROM snapshot_imports")), 1);
    QCOMPARE(scalar(QStringLiteral("SELECT last_snapshot_at FROM import_state WHERE singleton = 1")), 100);
}

QTEST_GUILESS_MAIN(SqliteImporterTest)
#include "sqlite_importer_test.moc"
