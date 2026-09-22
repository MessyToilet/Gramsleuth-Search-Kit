#include "db/BulkImporter.h"

#include "db/Validator.h"

#include <QFile>
#include <QFileInfo>
#include <QtConcurrent>

#include <stdexcept>

namespace gramsleuth::db {

BulkImporter::BulkImporter(QObject *parent) : QObject(parent)
{
    m_pool.setObjectName(QStringLiteral("gramsleuth-bulk-import"));
    m_pool.setMaxThreadCount(1);
}

BulkImporter::~BulkImporter()
{
    cancel();
    m_pool.waitForDone();
}

QFuture<SnapshotImportResult> BulkImporter::importFile(QString path, ImportOperation operation)
{
    if (!operation) throw std::invalid_argument("BulkImporter requires an import operation");
    const QFileInfo source(path);
    if (!source.isFile() || !source.isReadable()) {
        throw std::invalid_argument(
            QStringLiteral("Snapshot file is missing or unreadable: %1")
                .arg(source.absoluteFilePath()).toStdString());
    }
    path = source.absoluteFilePath();
    m_cancelled.store(false);
    return QtConcurrent::run(&m_pool,
        [this, path = std::move(path), operation = std::move(operation)] {
            return run(path, operation);
        });
}

void BulkImporter::cancel() noexcept
{
    m_cancelled.store(true);
}

bool BulkImporter::isCancellationRequested() const noexcept
{
    return m_cancelled.load();
}

SnapshotImportResult BulkImporter::run(const QString &path, const ImportOperation &operation)
{
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) {
        throw std::runtime_error(
            QStringLiteral("Unable to open snapshot file %1: %2").arg(path, file.errorString()).toStdString());
    }
    const qint64 size = file.size();
    if (size <= 0) throw SnapshotValidationError("snapshot file must not be empty");
    if (m_cancelled.load()) throw std::runtime_error("snapshot import cancelled");
    emit ingestProgress(0, size, 0);

    uchar *mapped = file.map(0, size);
    QByteArray fallback;
    QByteArray view;
    if (mapped) view = QByteArray::fromRawData(reinterpret_cast<const char *>(mapped), size);
    else {
        fallback = file.readAll();
        view = fallback;
    }
    core::Snapshot snapshot;
    try {
        snapshot = parseAndValidateSnapshot(view);
    } catch (...) {
        if (mapped) file.unmap(mapped);
        throw;
    }
    if (mapped) file.unmap(mapped);
    const int userCount = 1 + snapshot.following.users.size() + snapshot.followers.users.size();
    emit ingestProgress(size, size, userCount);
    if (m_cancelled.load()) throw std::runtime_error("snapshot import cancelled");
    auto result = operation(snapshot);
    emit ingestProgress(size, size, userCount);
    return result;
}

} // namespace gramsleuth::db
