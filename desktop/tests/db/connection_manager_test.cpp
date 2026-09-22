#include "db/ConnectionManager.h"

#include <QSettings>
#include <QTemporaryDir>
#include <QtTest>

using namespace gramsleuth::db;

class ConnectionManagerTest final : public QObject
{
    Q_OBJECT

private slots:
    void registersEightAndSwitchesWithoutRestart();
    void validatesAndRedactsPostgresUrls();
};

void ConnectionManagerTest::registersEightAndSwitchesWithoutRestart()
{
    QTemporaryDir directory;
    QVERIFY(directory.isValid());
    QSettings settings(directory.filePath(QStringLiteral("connections.ini")), QSettings::IniFormat);
    ConnectionManager manager(&settings);

    for (int index = 0; index < ConnectionManager::MaximumConnections; ++index) {
        ConnectionConfig connection{QString::number(index), QStringLiteral("Database %1").arg(index),
                                    DatabaseProvider::Sqlite,
                                    directory.filePath(QStringLiteral("%1.sqlite").arg(index))};
        QVERIFY2(manager.addConnection(connection), qPrintable(QStringLiteral("failed at %1").arg(index)));
    }
    QCOMPARE(manager.rowCount(), 8);
    QVERIFY(!manager.addConnection({QStringLiteral("overflow"), QStringLiteral("Overflow"),
                                    DatabaseProvider::Sqlite, directory.filePath("overflow.sqlite")}));
    QVERIFY(manager.setActiveConnection(QStringLiteral("7")));
    QCOMPARE(manager.activeConnectionId(), QStringLiteral("7"));

    ConnectionManager restored(&settings);
    QCOMPARE(restored.rowCount(), 8);
    QCOMPARE(restored.activeConnectionId(), QStringLiteral("7"));
}

void ConnectionManagerTest::validatesAndRedactsPostgresUrls()
{
    ConnectionConfig connection{QStringLiteral("remote"), QStringLiteral("Remote"),
                                DatabaseProvider::PostgreSql,
                                QStringLiteral("postgresql://alice:secret@example.test:5432/gramsleuth"), 12};
    QString error;
    QVERIFY(ConnectionManager::validate(connection, &error));
    const QString redacted = ConnectionManager::redactedLocation(connection);
    QVERIFY(!redacted.contains(QStringLiteral("secret")));
    QVERIFY(redacted.contains(QStringLiteral("REDACTED")));

    connection.location = QStringLiteral("https://example.test/not-postgres");
    QVERIFY(!ConnectionManager::validate(connection, &error));
}

QTEST_GUILESS_MAIN(ConnectionManagerTest)
#include "connection_manager_test.moc"
