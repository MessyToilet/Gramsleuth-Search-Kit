#include "db/DataService.h"

#include <QSettings>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QThread>
#include <QtTest>

using namespace gramsleuth;

class FakeBackend final : public db::IDataBackend
{
public:
    std::optional<core::User> getUserById(const core::UserId &id) override
    {
        workerThread = QThread::currentThread();
        return core::User{id, QStringLiteral("tester"), QStringLiteral("Test User")};
    }
    core::Page<core::User> searchUsers(const QString &, const core::PageRequest &) override { return {}; }
    core::Page<core::User> getFollowing(const core::UserId &, const core::PageRequest &) override { return {}; }
    core::Page<core::User> getFollowers(const core::UserId &, const core::PageRequest &) override { return {}; }
    core::Page<core::FollowPeriod> getHistory(const core::UserId &, const core::UserId &,
                                              const core::PageRequest &) override { return {}; }
    core::Page<core::User> graphCombine(const QList<core::UserId> &,
                                        core::RelationshipDirection, core::SetOperation,
                                        const core::PageRequest &) override { return {}; }
    db::ImportState getImportState() override { return {}; }
    db::SnapshotImportResult importSnapshot(const core::Snapshot &snapshot) override
    {
        return {snapshot.importId, {}, false, snapshot.snapshotAt};
    }

    QThread *workerThread = nullptr;
};

class DataServiceTest final : public QObject
{
    Q_OBJECT

private slots:
    void dispatchesEveryQueryOffTheUiThread();
    void selectsProviderLazilyAfterSwitch();
};

void DataServiceTest::dispatchesEveryQueryOffTheUiThread()
{
    QTemporaryDir directory;
    QSettings settings(directory.filePath(QStringLiteral("settings.ini")), QSettings::IniFormat);
    db::ConnectionManager connections(&settings);
    QVERIFY(connections.addConnection({QStringLiteral("local"), QStringLiteral("Local"),
                                       db::DatabaseProvider::Sqlite,
                                       directory.filePath(QStringLiteral("db.sqlite"))}));
    auto backend = std::make_shared<FakeBackend>();
    db::DataService service(&connections, [backend](const auto &) { return backend; });
    QSignalSpy started(&service, &db::DataService::requestStarted);

    auto future = service.getUserById(QStringLiteral("123"));
    future.waitForFinished();
    QCOMPARE(future.result()->id, QStringLiteral("123"));
    QVERIFY(backend->workerThread != QThread::currentThread());
    QCOMPARE(started.size(), 1);
    QVERIFY(!service.lastRequestId().isEmpty());
    QCOMPARE(started.first().first().toString(), service.lastRequestId());
}

void DataServiceTest::selectsProviderLazilyAfterSwitch()
{
    QTemporaryDir directory;
    QSettings settings(directory.filePath(QStringLiteral("settings.ini")), QSettings::IniFormat);
    db::ConnectionManager connections(&settings);
    QVERIFY(connections.addConnection({QStringLiteral("one"), QStringLiteral("One"),
                                       db::DatabaseProvider::Sqlite, directory.filePath("one.sqlite")}));
    QVERIFY(connections.addConnection({QStringLiteral("two"), QStringLiteral("Two"),
                                       db::DatabaseProvider::Sqlite, directory.filePath("two.sqlite")}));
    int factoryCalls = 0;
    db::DataService service(&connections, [&](const auto &) {
        ++factoryCalls;
        return std::make_shared<FakeBackend>();
    });
    service.getImportState().waitForFinished();
    QCOMPARE(factoryCalls, 1);
    QVERIFY(connections.setActiveConnection(QStringLiteral("two")));
    service.getImportState().waitForFinished();
    QCOMPARE(factoryCalls, 2);
}

QTEST_MAIN(DataServiceTest)
#include "data_service_test.moc"
