#pragma once

#include "core/types.h"
#include "db/ImportTypes.h"

#include <QFuture>
#include <QObject>
#include <QThreadPool>

#include <atomic>
#include <functional>

namespace gramsleuth::db {

class BulkImporter final : public QObject
{
    Q_OBJECT

public:
    using ImportOperation = std::function<SnapshotImportResult(const core::Snapshot &)>;
    static constexpr int UserBatchSize = 1000;

    explicit BulkImporter(QObject *parent = nullptr);
    ~BulkImporter() override;

    [[nodiscard]] QFuture<SnapshotImportResult> importFile(QString path,
                                                           ImportOperation operation);
    void cancel() noexcept;
    [[nodiscard]] bool isCancellationRequested() const noexcept;

signals:
    void ingestProgress(qint64 bytesProcessed, qint64 totalBytes, int usersValidated);

private:
    SnapshotImportResult run(const QString &path, const ImportOperation &operation);

    QThreadPool m_pool;
    std::atomic_bool m_cancelled{false};
};

} // namespace gramsleuth::db
