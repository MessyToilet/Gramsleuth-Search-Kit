#include "db/PostgresProvider.h"

#include <QMutex>
#include <QThread>
#include <QtConcurrent>
#include <QtTest>

using namespace gramsleuth::db;

class PostgresProviderTest final : public QObject
{
    Q_OBJECT

private slots:
    void validatesPoolAndRedactsCredentials();
    void serializesConcurrentImportsWithLockContract();
};

void PostgresProviderTest::validatesPoolAndRedactsCredentials()
{
    PostgresProvider provider(QStringLiteral("postgresql://alice:secret@localhost/gramsleuth"), 4);
    QCOMPARE(provider.poolMax(), 4);
    QVERIFY(!provider.redactedUrl().contains(QStringLiteral("secret")));
    QCOMPARE(PostgresProvider::importLockSql(),
             QStringLiteral("SELECT singleton FROM import_lock WHERE singleton = 1 FOR UPDATE"));
    QVERIFY_THROWS_EXCEPTION(std::invalid_argument,
                             PostgresProvider(QStringLiteral("https://localhost/nope"), 4));
}

void PostgresProviderTest::serializesConcurrentImportsWithLockContract()
{
    PostgresProvider provider(QStringLiteral("postgresql://localhost/gramsleuth"), 2);
    QMutex observations;
    int inside = 0;
    int maximumInside = 0;
    const auto task = [&] {
        provider.withMockImportLock([&] {
            QMutexLocker lock(&observations);
            ++inside;
            maximumInside = qMax(maximumInside, inside);
            lock.unlock();
            QThread::msleep(15);
            lock.relock();
            --inside;
        });
    };
    auto first = QtConcurrent::run(task);
    auto second = QtConcurrent::run(task);
    first.waitForFinished();
    second.waitForFinished();
    QCOMPARE(maximumInside, 1);
}

QTEST_MAIN(PostgresProviderTest)
#include "postgres_provider_test.moc"
