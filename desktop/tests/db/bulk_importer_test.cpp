#include "db/BulkImporter.h"

#include <QFile>
#include <QFileInfo>
#include <QException>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>

using namespace gramsleuth;

class BulkImporterTest final : public QObject
{
    Q_OBJECT

private slots:
    void importsOffThreadAndReportsProgress();
    void rejectsMissingFileAndPublishesBatchContract();
};

void BulkImporterTest::importsOffThreadAndReportsProgress()
{
    QTemporaryDir directory;
    const QString path = directory.filePath(QStringLiteral("snapshot.json"));
    QFile file(path);
    QVERIFY(file.open(QIODevice::WriteOnly));
    file.write(R"({"schemaVersion":1,"importId":"bulk","snapshotAt":1,
        "subject":{"id":"100","username":"subject","name":null},
        "following":{"complete":true,"users":[]},
        "followers":{"complete":true,"users":[]}})");
    file.close();

    db::BulkImporter importer;
    QSignalSpy progress(&importer, &db::BulkImporter::ingestProgress);
    QThread *worker = nullptr;
    auto future = importer.importFile(path, [&](const core::Snapshot &snapshot) {
        worker = QThread::currentThread();
        return db::SnapshotImportResult{snapshot.importId, QStringLiteral("hash"), false,
                                        snapshot.snapshotAt};
    });
    future.waitForFinished();
    QCOMPARE(future.result().importId, QStringLiteral("bulk"));
    QVERIFY(worker != QThread::currentThread());
    QTRY_VERIFY(progress.size() >= 2);
    QCOMPARE(progress.constLast().at(0).toLongLong(), QFileInfo(path).size());
    QCOMPARE(progress.constLast().at(2).toInt(), 1);
}

void BulkImporterTest::rejectsMissingFileAndPublishesBatchContract()
{
    QCOMPARE(db::BulkImporter::UserBatchSize, 1000);
    db::BulkImporter importer;
    auto future = importer.importFile(QStringLiteral("missing-snapshot.json"),
        [](const core::Snapshot &) { return db::SnapshotImportResult{}; });
    future.waitForFinished();
    // QtConcurrent transports non-QException worker failures as QUnhandledException.
    QVERIFY_THROWS_EXCEPTION(QException, future.result());
}

QTEST_GUILESS_MAIN(BulkImporterTest)
#include "bulk_importer_test.moc"
