#include "db/DataService.h"

#include <QMutexLocker>
#include <QThread>
#include <QUuid>
#include <QtConcurrent>

#include <stdexcept>
#include <utility>

namespace gramsleuth::db {

DataService::DataService(ConnectionManager *connections, BackendFactory factory, QObject *parent)
    : QObject(parent), m_connections(connections), m_factory(std::move(factory))
{
    if (!m_connections || !m_factory) {
        throw std::invalid_argument("DataService requires connections and a backend factory");
    }
    m_pool.setObjectName(QStringLiteral("gramsleuth-data-service"));
    m_pool.setMaxThreadCount(qMax(2, QThread::idealThreadCount()));
    connect(m_connections, &ConnectionManager::activeConnectionChanged,
            this, &DataService::clearBackend);
}

DataService::~DataService()
{
    m_pool.waitForDone();
}

QFuture<std::optional<core::User>> DataService::getUserById(core::UserId id)
{
    auto backend = backendForActiveConnection();
    beginRequest(QStringLiteral("getUserById"));
    return QtConcurrent::run(&m_pool, [backend = std::move(backend), id = std::move(id)] {
        return backend->getUserById(id);
    });
}

QFuture<core::Page<core::User>> DataService::searchUsers(QString query, core::PageRequest page)
{
    auto backend = backendForActiveConnection();
    beginRequest(QStringLiteral("searchUsers"));
    return QtConcurrent::run(&m_pool,
                             [backend = std::move(backend), query = std::move(query), page] {
                                 return backend->searchUsers(query, page);
                             });
}

QFuture<core::Page<core::User>> DataService::getFollowing(core::UserId id,
                                                           core::PageRequest page)
{
    auto backend = backendForActiveConnection();
    beginRequest(QStringLiteral("getFollowing"));
    return QtConcurrent::run(&m_pool, [backend = std::move(backend), id = std::move(id), page] {
        return backend->getFollowing(id, page);
    });
}

QFuture<core::Page<core::User>> DataService::getFollowers(core::UserId id,
                                                           core::PageRequest page)
{
    auto backend = backendForActiveConnection();
    beginRequest(QStringLiteral("getFollowers"));
    return QtConcurrent::run(&m_pool, [backend = std::move(backend), id = std::move(id), page] {
        return backend->getFollowers(id, page);
    });
}

QFuture<core::Page<core::FollowPeriod>> DataService::getHistory(core::UserId followerId,
                                                                core::UserId followedId,
                                                                core::PageRequest page)
{
    auto backend = backendForActiveConnection();
    beginRequest(QStringLiteral("getHistory"));
    return QtConcurrent::run(&m_pool,
                             [backend = std::move(backend), followerId = std::move(followerId),
                              followedId = std::move(followedId), page] {
                                 return backend->getHistory(followerId, followedId, page);
                             });
}

QFuture<core::Page<core::User>> DataService::graphCombine(
    QList<core::UserId> subjectIds, const core::RelationshipDirection direction,
    const core::SetOperation operation, core::PageRequest page)
{
    auto backend = backendForActiveConnection();
    beginRequest(QStringLiteral("graphCombine"));
    return QtConcurrent::run(&m_pool,
                             [backend = std::move(backend), subjectIds = std::move(subjectIds),
                              direction, operation, page] {
                                 return backend->graphCombine(subjectIds, direction, operation, page);
                             });
}

QFuture<ImportState> DataService::getImportState()
{
    auto backend = backendForActiveConnection();
    beginRequest(QStringLiteral("getImportState"));
    return QtConcurrent::run(&m_pool, [backend = std::move(backend)] {
        return backend->getImportState();
    });
}

QFuture<SnapshotImportResult> DataService::importSnapshot(core::Snapshot snapshot)
{
    auto backend = backendForActiveConnection();
    beginRequest(QStringLiteral("importSnapshot"));
    return QtConcurrent::run(&m_pool,
                             [backend = std::move(backend), snapshot = std::move(snapshot)] {
                                 return backend->importSnapshot(snapshot);
                             });
}

QString DataService::lastRequestId() const
{
    QMutexLocker lock(&m_mutex);
    return m_lastRequestId;
}

std::shared_ptr<IDataBackend> DataService::backendForActiveConnection()
{
    const auto connection = m_connections->activeConnection();
    if (!connection) {
        throw std::runtime_error("No active database connection is configured");
    }
    QMutexLocker lock(&m_mutex);
    if (!m_backend || m_backendConnectionId != connection->id) {
        m_backend = m_factory(*connection);
        if (!m_backend) {
            throw std::runtime_error("Backend factory returned no backend");
        }
        m_backendConnectionId = connection->id;
        emit providerChanged(ConnectionManager::providerName(connection->provider));
    }
    return m_backend;
}

QString DataService::beginRequest(const QString &operation)
{
    const QString requestId = QUuid::createUuid().toString(QUuid::WithoutBraces);
    {
        QMutexLocker lock(&m_mutex);
        m_lastRequestId = requestId;
    }
    emit requestStarted(requestId, operation);
    return requestId;
}

void DataService::clearBackend()
{
    QMutexLocker lock(&m_mutex);
    m_backend.reset();
    m_backendConnectionId.clear();
}

} // namespace gramsleuth::db
