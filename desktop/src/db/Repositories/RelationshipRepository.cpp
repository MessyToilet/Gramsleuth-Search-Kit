#include "db/Repositories/RelationshipRepository.h"

#include "db/Repositories/RepositoryUtils.h"

#include <QSet>
#include <QSqlError>
#include <QSqlQuery>

#include <stdexcept>
#include <utility>

namespace gramsleuth::db::repositories {
namespace {
constexpr auto JoinedUserColumns = R"(
    u.id, u.username, u.name, u.metadata, u.first_seen_at, u.last_seen_at, u.updated_at
)";

QList<core::User> changedUsers(QSqlDatabase database, const core::UserId &subjectId,
                               const char *column, core::Timestamp previous,
                               core::Timestamp current)
{
    QSqlQuery query(database);
    query.prepare(QStringLiteral(R"(
        SELECT %1 FROM follow_periods AS fp JOIN users AS u ON u.id = fp.follower_id
        WHERE fp.followed_id = ? AND fp.%2 > ? AND fp.%2 <= ?
        ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id
    )").arg(QString::fromLatin1(JoinedUserColumns), QString::fromLatin1(column)));
    query.addBindValue(subjectId);
    query.addBindValue(previous);
    query.addBindValue(current);
    if (!query.exec()) {
        throw std::runtime_error(query.lastError().text().toStdString());
    }
    QList<core::User> result;
    QSet<core::UserId> seen;
    while (query.next()) {
        auto user = mapUser(query);
        if (!seen.contains(user.id)) {
            seen.insert(user.id);
            result.append(std::move(user));
        }
    }
    return result;
}
}

RelationshipRepository::RelationshipRepository(QSqlDatabase database)
    : m_database(std::move(database)) {}

core::FollowerChanges RelationshipRepository::findFollowerChanges(
    const core::UserId &subjectId) const
{
    validateId(subjectId, "subjectId");
    QSqlQuery query(m_database);
    query.prepare(QStringLiteral(
        "SELECT snapshot_at FROM snapshot_imports WHERE subject_id = ? "
        "AND direction IN ('followers', 'both') ORDER BY snapshot_at DESC LIMIT 2"));
    query.addBindValue(subjectId);
    if (!query.exec()) {
        throw std::runtime_error(query.lastError().text().toStdString());
    }
    QList<core::Timestamp> snapshots;
    while (query.next()) {
        snapshots.append(query.value(0).toLongLong());
    }
    core::FollowerChanges changes;
    if (!snapshots.isEmpty()) changes.currentSnapshotAt = snapshots.at(0);
    if (snapshots.size() > 1) changes.previousSnapshotAt = snapshots.at(1);
    if (changes.currentSnapshotAt && changes.previousSnapshotAt) {
        changes.followedBy = changedUsers(m_database, subjectId, "first_seen_at",
                                          *changes.previousSnapshotAt, *changes.currentSnapshotAt);
        changes.unfollowedBy = changedUsers(m_database, subjectId, "ended_at",
                                            *changes.previousSnapshotAt, *changes.currentSnapshotAt);
    }
    return changes;
}

core::Page<core::User> RelationshipRepository::findCurrentFollowing(
    const core::UserId &subjectId, const core::PageRequest &page) const
{
    return current(subjectId, true, page);
}

core::Page<core::User> RelationshipRepository::findCurrentFollowers(
    const core::UserId &subjectId, const core::PageRequest &page) const
{
    return current(subjectId, false, page);
}

core::Page<core::User> RelationshipRepository::findFollowingAt(
    const core::UserId &subjectId, const core::Timestamp timestamp,
    const core::PageRequest &page) const
{
    return at(subjectId, timestamp, true, page);
}

core::Page<core::User> RelationshipRepository::findFollowersAt(
    const core::UserId &subjectId, const core::Timestamp timestamp,
    const core::PageRequest &page) const
{
    return at(subjectId, timestamp, false, page);
}

core::Page<core::FollowPeriod> RelationshipRepository::findHistory(
    const core::UserId &followerId, const core::UserId &followedId,
    const core::PageRequest &request) const
{
    validateId(followerId, "followerId");
    validateId(followedId, "followedId");
    const auto page = normalizePage(request);
    QSqlQuery query(m_database);
    query.prepare(QStringLiteral(R"(
        SELECT period_id, follower_id, followed_id, first_seen_at, last_seen_at, ended_at
        FROM follow_periods WHERE follower_id = ? AND followed_id = ?
        ORDER BY first_seen_at DESC, period_id DESC LIMIT ? OFFSET ?
    )"));
    query.addBindValue(followerId);
    query.addBindValue(followedId);
    query.addBindValue(page.limit + 1);
    query.addBindValue(page.offset);
    if (!query.exec()) {
        throw std::runtime_error(query.lastError().text().toStdString());
    }
    QList<core::FollowPeriod> periods;
    while (query.next()) {
        periods.append({query.value(0).toLongLong(), query.value(1).toString(),
                        query.value(2).toString(), query.value(3).toLongLong(),
                        query.value(4).toLongLong(),
                        query.value(5).isNull()
                            ? std::nullopt
                            : std::optional<core::Timestamp>(query.value(5).toLongLong())});
    }
    const bool hasMore = periods.size() > page.limit;
    if (hasMore) periods.removeLast();
    return {std::move(periods), page.limit, page.offset, hasMore};
}

core::Page<core::User> RelationshipRepository::current(
    const core::UserId &subjectId, const bool outgoing, const core::PageRequest &page) const
{
    validateId(subjectId, "subjectId");
    const QString resultColumn = outgoing ? QStringLiteral("followed_id") : QStringLiteral("follower_id");
    const QString subjectColumn = outgoing ? QStringLiteral("follower_id") : QStringLiteral("followed_id");
    return queryUserPage(m_database,
        QStringLiteral("SELECT %1 FROM follow_periods AS fp JOIN users AS u ON u.id = fp.%2 "
                       "WHERE fp.%3 = ? AND fp.ended_at IS NULL "
                       "ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id")
            .arg(QString::fromLatin1(JoinedUserColumns), resultColumn, subjectColumn),
        {subjectId}, page);
}

core::Page<core::User> RelationshipRepository::at(
    const core::UserId &subjectId, const core::Timestamp timestamp, const bool outgoing,
    const core::PageRequest &page) const
{
    validateId(subjectId, "subjectId");
    validateTimestamp(timestamp, "at");
    const QString resultColumn = outgoing ? QStringLiteral("followed_id") : QStringLiteral("follower_id");
    const QString subjectColumn = outgoing ? QStringLiteral("follower_id") : QStringLiteral("followed_id");
    return queryUserPage(m_database,
        QStringLiteral("SELECT %1 FROM follow_periods AS fp JOIN users AS u ON u.id = fp.%2 "
                       "WHERE fp.%3 = ? AND fp.first_seen_at <= ? "
                       "AND (fp.ended_at IS NULL OR fp.ended_at > ?) "
                       "ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id")
            .arg(QString::fromLatin1(JoinedUserColumns), resultColumn, subjectColumn),
        {subjectId, timestamp, timestamp}, page);
}

} // namespace gramsleuth::db::repositories
