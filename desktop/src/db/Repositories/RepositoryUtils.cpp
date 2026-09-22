#include "db/Repositories/RepositoryUtils.h"

#include <QJsonDocument>
#include <QSqlError>
#include <QSqlRecord>

#include <stdexcept>
#include <utility>

namespace gramsleuth::db::repositories {
namespace {

[[noreturn]] void queryError(const QSqlQuery &query)
{
    throw std::runtime_error(query.lastError().text().toStdString());
}

std::optional<QString> optionalString(const QVariant &value)
{
    return value.isNull() ? std::nullopt : std::optional<QString>(value.toString());
}

} // namespace

NormalizedPage normalizePage(const core::PageRequest &request)
{
    const int limit = request.limit.value_or(50);
    const int offset = request.offset.value_or(0);
    if (limit < 1 || limit > MaximumPageLimit) {
        throw std::invalid_argument("limit must be an integer from 1 through 200");
    }
    if (offset < 0) {
        throw std::invalid_argument("offset must be a nonnegative integer");
    }
    return {limit, offset};
}

void validateId(const core::UserId &id, const char *fieldName)
{
    if (!core::isValidUserId(id)) {
        throw std::invalid_argument(QStringLiteral("%1 must be a nonempty, digit-only string")
                                        .arg(QString::fromLatin1(fieldName)).toStdString());
    }
}

void validateTimestamp(const core::Timestamp timestamp, const char *fieldName)
{
    if (timestamp < 0) {
        throw std::invalid_argument(QStringLiteral("%1 must be a nonnegative timestamp")
                                        .arg(QString::fromLatin1(fieldName)).toStdString());
    }
}

QString escapeLikePrefix(const QString &value)
{
    QString result;
    result.reserve(value.size() * 2);
    for (const QChar character : value) {
        if (character == QLatin1Char('\\') || character == QLatin1Char('%')
            || character == QLatin1Char('_')) {
            result.append(QLatin1Char('\\'));
        }
        result.append(character);
    }
    return result;
}

core::User mapUser(const QSqlQuery &query)
{
    const QSqlRecord record = query.record();
    core::User user;
    user.id = query.value(record.indexOf(QStringLiteral("id"))).toString();
    user.username = optionalString(query.value(record.indexOf(QStringLiteral("username"))));
    user.name = optionalString(query.value(record.indexOf(QStringLiteral("name"))));
    const QVariant metadata = query.value(record.indexOf(QStringLiteral("metadata")));
    if (!metadata.isNull()) {
        const QJsonDocument document = QJsonDocument::fromJson(metadata.toByteArray());
        if (!document.isObject()) {
            throw std::runtime_error("Stored user metadata must be a JSON object or null");
        }
        user.metadata = document.object();
    }
    user.firstSeenAt = query.value(record.indexOf(QStringLiteral("first_seen_at"))).toLongLong();
    user.lastSeenAt = query.value(record.indexOf(QStringLiteral("last_seen_at"))).toLongLong();
    user.updatedAt = query.value(record.indexOf(QStringLiteral("updated_at"))).toLongLong();
    return user;
}

core::Page<core::User> queryUserPage(QSqlDatabase database, const QString &sql,
                                     const QVariantList &parameters,
                                     const core::PageRequest &request)
{
    const auto page = normalizePage(request);
    QSqlQuery query(database);
    if (!query.prepare(sql + QStringLiteral("\nLIMIT ? OFFSET ?"))) {
        queryError(query);
    }
    for (const auto &parameter : parameters) {
        query.addBindValue(parameter);
    }
    query.addBindValue(page.limit + 1);
    query.addBindValue(page.offset);
    if (!query.exec()) {
        queryError(query);
    }
    QList<core::User> users;
    while (query.next()) {
        users.append(mapUser(query));
    }
    const bool hasMore = users.size() > page.limit;
    if (hasMore) {
        users.removeLast();
    }
    return {std::move(users), page.limit, page.offset, hasMore};
}

} // namespace gramsleuth::db::repositories
