#include "db/Repositories/UserRepository.h"

#include "db/Repositories/RepositoryUtils.h"

#include <QSqlError>
#include <QSqlQuery>

#include <stdexcept>
#include <utility>

namespace gramsleuth::db::repositories {
namespace {
constexpr auto UserColumns = R"(
    id, username, name, metadata, first_seen_at, last_seen_at, updated_at
)";
}

UserRepository::UserRepository(QSqlDatabase database) : m_database(std::move(database)) {}

std::optional<core::User> UserRepository::findById(const core::UserId &id) const
{
    validateId(id);
    QSqlQuery query(m_database);
    query.prepare(QStringLiteral("SELECT %1 FROM users WHERE id = ?").arg(QString::fromLatin1(UserColumns)));
    query.addBindValue(id);
    if (!query.exec()) {
        throw std::runtime_error(query.lastError().text().toStdString());
    }
    return query.next() ? std::optional<core::User>(mapUser(query)) : std::nullopt;
}

std::optional<core::User> UserRepository::findByUsername(const QString &username) const
{
    if (username.trimmed().isEmpty()) {
        throw std::invalid_argument("username must be a nonempty string");
    }
    QSqlQuery query(m_database);
    query.prepare(QStringLiteral("SELECT %1 FROM users WHERE username = ? COLLATE NOCASE")
                      .arg(QString::fromLatin1(UserColumns)));
    query.addBindValue(username);
    if (!query.exec()) {
        throw std::runtime_error(query.lastError().text().toStdString());
    }
    return query.next() ? std::optional<core::User>(mapUser(query)) : std::nullopt;
}

core::Page<core::User> UserRepository::searchByNamePrefix(
    const QString &prefix, const core::PageRequest &page) const
{
    if (prefix.trimmed().isEmpty()) {
        throw std::invalid_argument("name prefix must be a nonempty string");
    }
    return queryUserPage(
        m_database,
        QStringLiteral("SELECT %1 FROM users WHERE name LIKE ? ESCAPE '\\' COLLATE NOCASE "
                       "ORDER BY name COLLATE NOCASE, id").arg(QString::fromLatin1(UserColumns)),
        {escapeLikePrefix(prefix) + QLatin1Char('%')}, page);
}

core::Page<core::User> UserRepository::search(const QString &value,
                                               const core::PageRequest &page) const
{
    QString queryValue = value.trimmed();
    if (queryValue.startsWith(QLatin1Char('@'))) {
        queryValue.remove(0, 1);
    }
    if (queryValue.isEmpty()) {
        throw std::invalid_argument("search query must be a nonempty string");
    }
    const QString prefix = escapeLikePrefix(queryValue) + QLatin1Char('%');
    const QString sql = QStringLiteral(R"(
        SELECT %1 FROM users
        WHERE id LIKE ? ESCAPE '\' OR username LIKE ? ESCAPE '\' COLLATE NOCASE
           OR name LIKE ? ESCAPE '\' COLLATE NOCASE
        ORDER BY CASE WHEN id = ? THEN 0 WHEN username = ? COLLATE NOCASE THEN 1
                      WHEN username LIKE ? ESCAPE '\' COLLATE NOCASE THEN 2
                      WHEN id LIKE ? ESCAPE '\' THEN 3 ELSE 4 END,
                 username IS NULL, username COLLATE NOCASE, name COLLATE NOCASE, id
    )").arg(QString::fromLatin1(UserColumns));
    return queryUserPage(m_database, sql,
                         {prefix, prefix, prefix, queryValue, queryValue, prefix, prefix}, page);
}

} // namespace gramsleuth::db::repositories
