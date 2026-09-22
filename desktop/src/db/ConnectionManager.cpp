#include "db/ConnectionManager.h"

#include <QDir>
#include <QFileInfo>
#include <QUrl>
#include <QUuid>

namespace gramsleuth::db {
namespace {

QString healthName(const ConnectionHealth health)
{
    switch (health) {
    case ConnectionHealth::Healthy:
        return QStringLiteral("healthy");
    case ConnectionHealth::Unhealthy:
        return QStringLiteral("unhealthy");
    case ConnectionHealth::Unknown:
        return QStringLiteral("unknown");
    }
    return QStringLiteral("unknown");
}

DatabaseProvider providerFromName(const QString &name)
{
    return name == QStringLiteral("postgresql") ? DatabaseProvider::PostgreSql
                                                 : DatabaseProvider::Sqlite;
}

} // namespace

ConnectionManager::ConnectionManager(QObject *parent)
    : QAbstractListModel(parent),
      m_ownedSettings(std::make_unique<QSettings>(QStringLiteral("Gramsleuth"),
                                                   QStringLiteral("SearchKit"))),
      m_settings(m_ownedSettings.get())
{
    load();
}

ConnectionManager::ConnectionManager(QSettings *settings, QObject *parent)
    : QAbstractListModel(parent), m_settings(settings)
{
    Q_ASSERT(m_settings);
    load();
}

int ConnectionManager::rowCount(const QModelIndex &parent) const
{
    return parent.isValid() ? 0 : m_connections.size();
}

QVariant ConnectionManager::data(const QModelIndex &index, const int role) const
{
    if (!index.isValid() || index.row() < 0 || index.row() >= m_connections.size()) {
        return {};
    }
    const auto &connection = m_connections.at(index.row());
    switch (role) {
    case Qt::DisplayRole:
    case NameRole:
        return connection.name;
    case IdRole:
        return connection.id;
    case ProviderRole:
        return providerName(connection.provider);
    case LocationRole:
        return redactedLocation(connection);
    case PoolMaxRole:
        return connection.poolMax;
    case HealthRole:
        return healthName(connection.health);
    case ActiveRole:
        return connection.id == m_activeId;
    default:
        return {};
    }
}

QHash<int, QByteArray> ConnectionManager::roleNames() const
{
    return {{IdRole, "connectionId"}, {NameRole, "name"}, {ProviderRole, "provider"},
            {LocationRole, "location"}, {PoolMaxRole, "poolMax"}, {HealthRole, "health"},
            {ActiveRole, "active"}};
}

QList<ConnectionConfig> ConnectionManager::connections() const
{
    return m_connections;
}

std::optional<ConnectionConfig> ConnectionManager::activeConnection() const
{
    const int index = indexOf(m_activeId);
    return index < 0 ? std::nullopt
                     : std::optional<ConnectionConfig>(m_connections.at(index));
}

QString ConnectionManager::activeConnectionId() const
{
    return m_activeId;
}

bool ConnectionManager::addConnection(ConnectionConfig connection, QString *error)
{
    if (m_connections.size() >= MaximumConnections) {
        return fail(error, QStringLiteral("At most eight named connections are supported."));
    }
    if (connection.id.trimmed().isEmpty()) {
        connection.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
    }
    if (indexOf(connection.id) >= 0) {
        return fail(error, QStringLiteral("Connection IDs must be unique."));
    }
    for (const auto &existing : m_connections) {
        if (existing.name.compare(connection.name, Qt::CaseInsensitive) == 0) {
            return fail(error, QStringLiteral("Connection names must be unique."));
        }
    }
    if (!validate(connection, error)) {
        return false;
    }

    const int row = m_connections.size();
    beginInsertRows({}, row, row);
    m_connections.append(std::move(connection));
    endInsertRows();
    if (m_activeId.isEmpty()) {
        m_activeId = m_connections.constLast().id;
        emit activeConnectionChanged(m_activeId);
    }
    save();
    return true;
}

bool ConnectionManager::updateConnection(const ConnectionConfig &connection, QString *error)
{
    const int row = indexOf(connection.id);
    if (row < 0) {
        return fail(error, QStringLiteral("Connection does not exist."));
    }
    if (!validate(connection, error)) {
        return false;
    }
    for (int index = 0; index < m_connections.size(); ++index) {
        if (index != row
            && m_connections.at(index).name.compare(connection.name, Qt::CaseInsensitive) == 0) {
            return fail(error, QStringLiteral("Connection names must be unique."));
        }
    }
    m_connections[row] = connection;
    emit dataChanged(index(row), index(row));
    save();
    return true;
}

bool ConnectionManager::removeConnection(const QString &id, QString *error)
{
    const int row = indexOf(id);
    if (row < 0) {
        return fail(error, QStringLiteral("Connection does not exist."));
    }
    beginRemoveRows({}, row, row);
    m_connections.removeAt(row);
    endRemoveRows();
    if (m_activeId == id) {
        m_activeId = m_connections.isEmpty() ? QString() : m_connections.constFirst().id;
        emit activeConnectionChanged(m_activeId);
    }
    save();
    return true;
}

bool ConnectionManager::setActiveConnection(const QString &id, QString *error)
{
    const int next = indexOf(id);
    if (next < 0) {
        return fail(error, QStringLiteral("Connection does not exist."));
    }
    if (m_activeId == id) {
        return true;
    }
    const int previous = indexOf(m_activeId);
    m_activeId = id;
    if (previous >= 0) {
        emit dataChanged(index(previous), index(previous), {ActiveRole});
    }
    emit dataChanged(index(next), index(next), {ActiveRole});
    save();
    emit activeConnectionChanged(id);
    return true;
}

bool ConnectionManager::setHealth(const QString &id, const ConnectionHealth health)
{
    const int row = indexOf(id);
    if (row < 0) {
        return false;
    }
    m_connections[row].health = health;
    emit dataChanged(index(row), index(row), {HealthRole});
    return true;
}

bool ConnectionManager::validate(ConnectionConfig connection, QString *error)
{
    if (connection.name.trimmed().isEmpty()) {
        return fail(error, QStringLiteral("Connection name must not be empty."));
    }
    if (connection.poolMax < 1 || connection.poolMax > 50) {
        return fail(error, QStringLiteral("Pool size must be between 1 and 50."));
    }
    if (connection.provider == DatabaseProvider::Sqlite) {
        if (connection.location.trimmed().isEmpty()) {
            return fail(error, QStringLiteral("SQLite path must not be empty."));
        }
        return true;
    }

    const QUrl url(connection.location, QUrl::StrictMode);
    if (!url.isValid() || (url.scheme() != QStringLiteral("postgresql")
                           && url.scheme() != QStringLiteral("postgres"))
        || url.host().isEmpty() || url.path().size() <= 1) {
        return fail(error,
                    QStringLiteral("PostgreSQL URL must include scheme, host, and database."));
    }
    return true;
}

QString ConnectionManager::redactedLocation(const ConnectionConfig &connection)
{
    if (connection.provider == DatabaseProvider::Sqlite) {
        return QDir::toNativeSeparators(connection.location);
    }
    QUrl url(connection.location);
    if (!url.password().isEmpty()) {
        url.setPassword(QStringLiteral("REDACTED"));
    }
    return url.toDisplayString(QUrl::DecodeReserved);
}

QString ConnectionManager::providerName(const DatabaseProvider provider)
{
    return provider == DatabaseProvider::Sqlite ? QStringLiteral("sqlite")
                                                 : QStringLiteral("postgresql");
}

void ConnectionManager::load()
{
    m_activeId = m_settings->value(QStringLiteral("database/activeConnection")).toString();
    const int count = m_settings->beginReadArray(QStringLiteral("database/connections"));
    m_connections.reserve(qMin(count, MaximumConnections));
    for (int row = 0; row < qMin(count, MaximumConnections); ++row) {
        m_settings->setArrayIndex(row);
        ConnectionConfig connection;
        connection.id = m_settings->value(QStringLiteral("id")).toString();
        connection.name = m_settings->value(QStringLiteral("name")).toString();
        connection.provider = providerFromName(m_settings->value(QStringLiteral("provider")).toString());
        connection.location = m_settings->value(QStringLiteral("location")).toString();
        connection.poolMax = m_settings->value(QStringLiteral("poolMax"), 10).toInt();
        if (validate(connection)) {
            m_connections.append(std::move(connection));
        }
    }
    m_settings->endArray();
    if (indexOf(m_activeId) < 0) {
        m_activeId = m_connections.isEmpty() ? QString() : m_connections.constFirst().id;
    }
}

void ConnectionManager::save() const
{
    m_settings->setValue(QStringLiteral("database/activeConnection"), m_activeId);
    m_settings->beginWriteArray(QStringLiteral("database/connections"), m_connections.size());
    for (int row = 0; row < m_connections.size(); ++row) {
        m_settings->setArrayIndex(row);
        const auto &connection = m_connections.at(row);
        m_settings->setValue(QStringLiteral("id"), connection.id);
        m_settings->setValue(QStringLiteral("name"), connection.name);
        m_settings->setValue(QStringLiteral("provider"), providerName(connection.provider));
        m_settings->setValue(QStringLiteral("location"), connection.location);
        m_settings->setValue(QStringLiteral("poolMax"), connection.poolMax);
    }
    m_settings->endArray();
    m_settings->sync();
}

int ConnectionManager::indexOf(const QString &id) const
{
    for (int row = 0; row < m_connections.size(); ++row) {
        if (m_connections.at(row).id == id) {
            return row;
        }
    }
    return -1;
}

bool ConnectionManager::fail(QString *error, const QString &message)
{
    if (error) {
        *error = message;
    }
    return false;
}

} // namespace gramsleuth::db
