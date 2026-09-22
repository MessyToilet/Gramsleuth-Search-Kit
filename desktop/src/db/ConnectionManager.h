#pragma once

#include <QAbstractListModel>
#include <QList>
#include <QSettings>
#include <QString>

#include <memory>
#include <optional>

namespace gramsleuth::db {

enum class DatabaseProvider { Sqlite, PostgreSql };
enum class ConnectionHealth { Unknown, Healthy, Unhealthy };

struct ConnectionConfig {
    QString id;
    QString name;
    DatabaseProvider provider = DatabaseProvider::Sqlite;
    QString location;
    int poolMax = 10;
    ConnectionHealth health = ConnectionHealth::Unknown;

    bool operator==(const ConnectionConfig &) const = default;
};

class ConnectionManager final : public QAbstractListModel
{
    Q_OBJECT

public:
    enum Role {
        IdRole = Qt::UserRole + 1,
        NameRole,
        ProviderRole,
        LocationRole,
        PoolMaxRole,
        HealthRole,
        ActiveRole
    };
    Q_ENUM(Role)

    static constexpr int MaximumConnections = 8;

    explicit ConnectionManager(QObject *parent = nullptr);
    explicit ConnectionManager(QSettings *settings, QObject *parent = nullptr);

    [[nodiscard]] int rowCount(const QModelIndex &parent = {}) const override;
    [[nodiscard]] QVariant data(const QModelIndex &index, int role) const override;
    [[nodiscard]] QHash<int, QByteArray> roleNames() const override;

    [[nodiscard]] QList<ConnectionConfig> connections() const;
    [[nodiscard]] std::optional<ConnectionConfig> activeConnection() const;
    [[nodiscard]] QString activeConnectionId() const;

    bool addConnection(ConnectionConfig connection, QString *error = nullptr);
    bool updateConnection(const ConnectionConfig &connection, QString *error = nullptr);
    bool removeConnection(const QString &id, QString *error = nullptr);
    bool setActiveConnection(const QString &id, QString *error = nullptr);
    bool setHealth(const QString &id, ConnectionHealth health);

    [[nodiscard]] static bool validate(ConnectionConfig connection, QString *error = nullptr);
    [[nodiscard]] static QString redactedLocation(const ConnectionConfig &connection);
    [[nodiscard]] static QString providerName(DatabaseProvider provider);

signals:
    void activeConnectionChanged(const QString &id);

private:
    void load();
    void save() const;
    [[nodiscard]] int indexOf(const QString &id) const;
    static bool fail(QString *error, const QString &message);

    QList<ConnectionConfig> m_connections;
    QString m_activeId;
    std::unique_ptr<QSettings> m_ownedSettings;
    QSettings *m_settings = nullptr;
};

} // namespace gramsleuth::db
