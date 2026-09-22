#include "db/ImportQueue.h"

#include <QFile>
#include <QFileInfo>
#include <QSettings>
#include <QTemporaryDir>
#include <QtTest>

using namespace gramsleuth;

class ImportQueueTest final : public QObject
{
    Q_OBJECT

private slots:
    void ordersByWatermarkAndSurvivesRestart();
    void rejectsInvalidFileAtomically();
};

static QString writeSnapshot(const QString &directory, const QString &name,
                             const qint64 snapshotAt)
{
    const QString path = directory + QLatin1Char('/') + name + QStringLiteral(".json");
    QFile file(path);
    if (!file.open(QIODevice::WriteOnly)) return {};
    file.write(QStringLiteral(R"({"schemaVersion":1,"importId":"%1","snapshotAt":%2,
        "subject":{"id":"100","username":"subject","name":null},
        "following":{"complete":true,"users":[]},
        "followers":{"complete":true,"users":[]}})")
        .arg(name).arg(snapshotAt).toUtf8());
    return path;
}

void ImportQueueTest::ordersByWatermarkAndSurvivesRestart()
{
    QTemporaryDir directory;
    const QString later = writeSnapshot(directory.path(), QStringLiteral("later"), 200);
    const QString earlier = writeSnapshot(directory.path(), QStringLiteral("earlier"), 100);
    const QString settingsPath = directory.filePath(QStringLiteral("settings.ini"));
    {
        QSettings settings(settingsPath, QSettings::IniFormat);
        db::ImportQueue queue(&settings);
        QVERIFY(queue.enqueueFiles({later, earlier}));
        QCOMPARE(queue.rowCount(), 2);
        QCOMPARE(queue.itemAt(0).snapshotAt, 100);
        QCOMPARE(queue.itemAt(1).snapshotAt, 200);
        QCOMPARE(queue.nextPending()->path, QFileInfo(earlier).absoluteFilePath());
        QVERIFY(queue.updateStatus(earlier, db::ImportQueueStatus::Imported,
                                   QStringLiteral("request-1")));
    }
    {
        QSettings settings(settingsPath, QSettings::IniFormat);
        db::ImportQueue restored(&settings);
        QCOMPARE(restored.rowCount(), 2);
        QCOMPARE(restored.itemAt(0).status, db::ImportQueueStatus::Imported);
        QCOMPARE(restored.itemAt(0).requestId, QStringLiteral("request-1"));
        QCOMPARE(restored.nextPending()->path, QFileInfo(later).absoluteFilePath());
    }
}

void ImportQueueTest::rejectsInvalidFileAtomically()
{
    QTemporaryDir directory;
    const QString valid = writeSnapshot(directory.path(), QStringLiteral("valid"), 100);
    const QString invalid = directory.filePath(QStringLiteral("invalid.json"));
    QFile file(invalid);
    QVERIFY(file.open(QIODevice::WriteOnly));
    file.write("not-json");
    file.close();
    QSettings settings(directory.filePath(QStringLiteral("settings.ini")), QSettings::IniFormat);
    db::ImportQueue queue(&settings);
    QString error;
    QVERIFY(!queue.enqueueFiles({valid, invalid}, &error));
    QVERIFY(!error.isEmpty());
    QCOMPARE(queue.rowCount(), 0);
}

QTEST_GUILESS_MAIN(ImportQueueTest)
#include "import_queue_test.moc"
