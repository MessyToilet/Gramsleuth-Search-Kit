#pragma once

#include "core/types.h"
#include "db/ConnectionManager.h"

#include <QFuture>
#include <QMutex>
#include <QObject>
#include <QThreadPool>

#include <functional>
#include <memory>

namespace gramsleuth::db {

struct ImportState {
    std::optional<core::Timestamp> lastSnapshotAt;
};

struct SnapshotImportResult {
    QString importId;
    bool replayed = false;
    core::Timestamp snapshotAt = 0;
};

class IDataBackend
{
public:
    virtual ~IDataBackend() = default;

    virtual std::optional<core::User> getUserById(const core::UserId &id) = 0;
    virtual core::Page<core::User> searchUsers(const QString &query,
                                               const core::PageRequest &page) = 0;
    virtual core::Page<core::User> getFollowing(const core::UserId &id,
                                                const core::PageRequest &page) = 0;
    virtual core::Page<core::User> getFollowers(const core::UserId &id,
                                                const core::PageRequest &page) = 0;
    virtual core::Page<core::FollowPeriod> getHistory(const core::UserId &followerId,
                                                      const core::UserId &followedId,
                                                      const core::PageRequest &page) = 0;
    virtual core::Page<core::User> graphCombine(const QList<core::UserId> &subjectIds,
                                                core::RelationshipDirection direction,
                                                core::SetOperation operation,
                                                const core::PageRequest &page) = 0;
    virtual ImportState getImportState() = 0;
    virtual SnapshotImportResult importSnapshot(const core::Snapshot &snapshot) = 0;
};

class IDataService
{
public:
    virtual ~IDataService() = default;

    virtual QFuture<std::optional<core::User>> getUserById(core::UserId id) = 0;
    virtual QFuture<core::Page<core::User>> searchUsers(QString query,
                                                        core::PageRequest page = {}) = 0;
    virtual QFuture<core::Page<core::User>> getFollowing(core::UserId id,
                                                         core::PageRequest page = {}) = 0;
    virtual QFuture<core::Page<core::User>> getFollowers(core::UserId id,
                                                         core::PageRequest page = {}) = 0;
    virtual QFuture<core::Page<core::FollowPeriod>> getHistory(core::UserId followerId,
                                                               core::UserId followedId,
                                                               core::PageRequest page = {}) = 0;
    virtual QFuture<core::Page<core::User>> graphCombine(
        QList<core::UserId> subjectIds, core::RelationshipDirection direction,
        core::SetOperation operation, core::PageRequest page = {}) = 0;
    virtual QFuture<ImportState> getImportState() = 0;
    virtual QFuture<SnapshotImportResult> importSnapshot(core::Snapshot snapshot) = 0;
    [[nodiscard]] virtual QString lastRequestId() const = 0;
};

class DataService final : public QObject, public IDataService
{
    Q_OBJECT

public:
    using BackendFactory = std::function<std::shared_ptr<IDataBackend>(const ConnectionConfig &)>;

    DataService(ConnectionManager *connections, BackendFactory factory, QObject *parent = nullptr);
    ~DataService() override;

    QFuture<std::optional<core::User>> getUserById(core::UserId id) override;
    QFuture<core::Page<core::User>> searchUsers(QString query,
                                                core::PageRequest page = {}) override;
    QFuture<core::Page<core::User>> getFollowing(core::UserId id,
                                                 core::PageRequest page = {}) override;
    QFuture<core::Page<core::User>> getFollowers(core::UserId id,
                                                 core::PageRequest page = {}) override;
    QFuture<core::Page<core::FollowPeriod>> getHistory(core::UserId followerId,
                                                       core::UserId followedId,
                                                       core::PageRequest page = {}) override;
    QFuture<core::Page<core::User>> graphCombine(
        QList<core::UserId> subjectIds, core::RelationshipDirection direction,
        core::SetOperation operation, core::PageRequest page = {}) override;
    QFuture<ImportState> getImportState() override;
    QFuture<SnapshotImportResult> importSnapshot(core::Snapshot snapshot) override;
    [[nodiscard]] QString lastRequestId() const override;

signals:
    void requestStarted(const QString &requestId, const QString &operation);
    void providerChanged(const QString &provider);

private:
    std::shared_ptr<IDataBackend> backendForActiveConnection();
    QString beginRequest(const QString &operation);
    void clearBackend();

    ConnectionManager *m_connections;
    BackendFactory m_factory;
    QThreadPool m_pool;
    mutable QMutex m_mutex;
    QString m_backendConnectionId;
    QString m_lastRequestId;
    std::shared_ptr<IDataBackend> m_backend;
};

} // namespace gramsleuth::db
