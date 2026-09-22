#include "db/ImportQueue.h"

#include "db/Validator.h"

#include <QFile>
#include <QFileInfo>
#include <QMimeData>
#include <QUrl>

#include <algorithm>
#include <stdexcept>

namespace gramsleuth::db {

ImportQueue::ImportQueue(QSettings *settings, QObject *parent)
    : QAbstractTableModel(parent), m_settings(settings)
{
    if (!m_settings) throw std::invalid_argument("ImportQueue requires QSettings");
    connect(&m_watcher, &QFileSystemWatcher::fileChanged,
            this, &ImportQueue::queuedFileChanged);
    load();
}

int ImportQueue::rowCount(const QModelIndex &parent) const
{
    return parent.isValid() ? 0 : m_items.size();
}

int ImportQueue::columnCount(const QModelIndex &parent) const
{
    return parent.isValid() ? 0 : ColumnCount;
}

QVariant ImportQueue::data(const QModelIndex &index, const int role) const
{
    if (!index.isValid() || index.row() >= m_items.size()) return {};
    const auto &item = m_items.at(index.row());
    if (role == Qt::ToolTipRole) return item.error.isEmpty() ? QVariant(item.path) : QVariant(item.error);
    if (role != Qt::DisplayRole) return {};
    switch (index.column()) {
    case FileColumn: return QFileInfo(item.path).fileName();
    case SnapshotAtColumn: return item.snapshotAt;
    case HashColumn: return item.payloadHash;
    case StatusColumn: return statusName(item.status);
    case RequestIdColumn: return item.requestId;
    default: return {};
    }
}

QVariant ImportQueue::headerData(const int section, const Qt::Orientation orientation,
                                 const int role) const
{
    if (orientation != Qt::Horizontal || role != Qt::DisplayRole) return {};
    static const QStringList headers{QStringLiteral("File"), QStringLiteral("Snapshot at"),
        QStringLiteral("SHA-256"), QStringLiteral("Status"), QStringLiteral("Request ID")};
    return headers.value(section);
}

Qt::ItemFlags ImportQueue::flags(const QModelIndex &index) const
{
    auto result = QAbstractTableModel::flags(index);
    if (!index.isValid()) result |= Qt::ItemIsDropEnabled;
    return result;
}

QStringList ImportQueue::mimeTypes() const
{
    return {QStringLiteral("text/uri-list")};
}

bool ImportQueue::dropMimeData(const QMimeData *data, const Qt::DropAction action, int, int,
                               const QModelIndex &)
{
    if (action == Qt::IgnoreAction) return true;
    if (!data || !data->hasUrls()) return false;
    QStringList paths;
    for (const auto &url : data->urls()) {
        if (url.isLocalFile()) paths.append(url.toLocalFile());
    }
    return enqueueFiles(paths);
}

Qt::DropActions ImportQueue::supportedDropActions() const
{
    return Qt::CopyAction;
}

bool ImportQueue::enqueueFiles(const QStringList &paths, QString *error)
{
    QList<ImportQueueItem> additions;
    try {
        for (const auto &inputPath : paths) {
            const QString path = QFileInfo(inputPath).absoluteFilePath();
            if (std::any_of(m_items.cbegin(), m_items.cend(),
                            [&](const auto &item) { return item.path == path; })
                || std::any_of(additions.cbegin(), additions.cend(),
                               [&](const auto &item) { return item.path == path; })) continue;
            QFile file(path);
            if (!file.open(QIODevice::ReadOnly)) {
                throw SnapshotValidationError(
                    QStringLiteral("Unable to read %1: %2").arg(path, file.errorString()).toStdString());
            }
            const auto snapshot = parseAndValidateSnapshot(file.readAll());
            additions.append({path, hashSnapshot(snapshot), ImportQueueStatus::Pending,
                              {}, {}, snapshot.snapshotAt});
        }
    } catch (const std::exception &exception) {
        if (error) *error = QString::fromUtf8(exception.what());
        return false;
    }
    if (additions.isEmpty()) return true;
    beginResetModel();
    m_items.append(additions);
    sortByWatermark();
    endResetModel();
    for (const auto &item : additions) {
        if (QFileInfo::exists(item.path)) m_watcher.addPath(item.path);
    }
    save();
    return true;
}

bool ImportQueue::updateStatus(const QString &path, const ImportQueueStatus status,
                               QString requestId, QString error)
{
    const QString absolutePath = QFileInfo(path).absoluteFilePath();
    for (int row = 0; row < m_items.size(); ++row) {
        auto &item = m_items[row];
        if (item.path != absolutePath) continue;
        item.status = status;
        item.requestId = std::move(requestId);
        item.error = std::move(error);
        emit dataChanged(index(row, StatusColumn), index(row, RequestIdColumn));
        save();
        return true;
    }
    return false;
}

std::optional<ImportQueueItem> ImportQueue::nextPending() const
{
    for (const auto &item : m_items) {
        if (item.status == ImportQueueStatus::Pending) return item;
    }
    return std::nullopt;
}

ImportQueueItem ImportQueue::itemAt(const int row) const
{
    return row >= 0 && row < m_items.size() ? m_items.at(row) : ImportQueueItem{};
}

void ImportQueue::clearFinished()
{
    beginResetModel();
    m_items.erase(std::remove_if(m_items.begin(), m_items.end(), [](const auto &item) {
        return item.status != ImportQueueStatus::Pending;
    }), m_items.end());
    endResetModel();
    save();
}

void ImportQueue::load()
{
    const int count = m_settings->beginReadArray(QStringLiteral("ingest/queue"));
    for (int index = 0; index < count; ++index) {
        m_settings->setArrayIndex(index);
        ImportQueueItem item;
        item.path = m_settings->value(QStringLiteral("path")).toString();
        item.payloadHash = m_settings->value(QStringLiteral("hash")).toString();
        item.status = static_cast<ImportQueueStatus>(m_settings->value(QStringLiteral("status")).toInt());
        item.requestId = m_settings->value(QStringLiteral("requestId")).toString();
        item.error = m_settings->value(QStringLiteral("error")).toString();
        item.snapshotAt = m_settings->value(QStringLiteral("snapshotAt")).toLongLong();
        if (!item.path.isEmpty()) m_items.append(std::move(item));
    }
    m_settings->endArray();
    sortByWatermark();
    QStringList watched;
    for (const auto &item : m_items) if (QFileInfo::exists(item.path)) watched.append(item.path);
    if (!watched.isEmpty()) m_watcher.addPaths(watched);
}

void ImportQueue::save() const
{
    m_settings->beginWriteArray(QStringLiteral("ingest/queue"), m_items.size());
    for (int index = 0; index < m_items.size(); ++index) {
        m_settings->setArrayIndex(index);
        const auto &item = m_items.at(index);
        m_settings->setValue(QStringLiteral("path"), item.path);
        m_settings->setValue(QStringLiteral("hash"), item.payloadHash);
        m_settings->setValue(QStringLiteral("status"), static_cast<int>(item.status));
        m_settings->setValue(QStringLiteral("requestId"), item.requestId);
        m_settings->setValue(QStringLiteral("error"), item.error);
        m_settings->setValue(QStringLiteral("snapshotAt"), item.snapshotAt);
    }
    m_settings->endArray();
    m_settings->sync();
}

void ImportQueue::sortByWatermark()
{
    std::stable_sort(m_items.begin(), m_items.end(), [](const auto &left, const auto &right) {
        return left.snapshotAt < right.snapshotAt;
    });
}

QString ImportQueue::statusName(const ImportQueueStatus status)
{
    switch (status) {
    case ImportQueueStatus::Pending: return QStringLiteral("Pending");
    case ImportQueueStatus::Imported: return QStringLiteral("Imported");
    case ImportQueueStatus::Replayed: return QStringLiteral("Replayed");
    case ImportQueueStatus::Rejected: return QStringLiteral("Rejected");
    }
    return {};
}

} // namespace gramsleuth::db
