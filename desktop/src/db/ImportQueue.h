#pragma once

#include "core/types.h"

#include <QAbstractTableModel>
#include <QFileSystemWatcher>
#include <QSettings>

namespace gramsleuth::db {

enum class ImportQueueStatus { Pending, Imported, Replayed, Rejected };

struct ImportQueueItem {
    QString path;
    QString payloadHash;
    ImportQueueStatus status = ImportQueueStatus::Pending;
    QString requestId;
    QString error;
    core::Timestamp snapshotAt = 0;
};

class ImportQueue final : public QAbstractTableModel
{
    Q_OBJECT

public:
    enum Column { FileColumn, SnapshotAtColumn, HashColumn, StatusColumn, RequestIdColumn, ColumnCount };
    explicit ImportQueue(QSettings *settings, QObject *parent = nullptr);

    int rowCount(const QModelIndex &parent = {}) const override;
    int columnCount(const QModelIndex &parent = {}) const override;
    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
    QVariant headerData(int section, Qt::Orientation orientation,
                        int role = Qt::DisplayRole) const override;
    Qt::ItemFlags flags(const QModelIndex &index) const override;
    QStringList mimeTypes() const override;
    bool dropMimeData(const QMimeData *data, Qt::DropAction action, int row, int column,
                      const QModelIndex &parent) override;
    Qt::DropActions supportedDropActions() const override;

    bool enqueueFiles(const QStringList &paths, QString *error = nullptr);
    bool updateStatus(const QString &path, ImportQueueStatus status,
                      QString requestId = {}, QString error = {});
    [[nodiscard]] std::optional<ImportQueueItem> nextPending() const;
    [[nodiscard]] ImportQueueItem itemAt(int row) const;
    void clearFinished();

signals:
    void queuedFileChanged(const QString &path);

private:
    void load();
    void save() const;
    void sortByWatermark();
    static QString statusName(ImportQueueStatus status);

    QSettings *m_settings;
    QFileSystemWatcher m_watcher;
    QList<ImportQueueItem> m_items;
};

} // namespace gramsleuth::db
