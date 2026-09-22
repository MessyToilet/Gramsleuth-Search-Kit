#pragma once

#include "core/types.h"

#include <QSqlDatabase>

namespace gramsleuth::db::repositories {

class RelationshipRepository final
{
public:
    explicit RelationshipRepository(QSqlDatabase database);

    [[nodiscard]] core::FollowerChanges findFollowerChanges(const core::UserId &subjectId) const;
    [[nodiscard]] core::Page<core::User> findCurrentFollowing(
        const core::UserId &subjectId, const core::PageRequest &page = {}) const;
    [[nodiscard]] core::Page<core::User> findCurrentFollowers(
        const core::UserId &subjectId, const core::PageRequest &page = {}) const;
    [[nodiscard]] core::Page<core::User> findFollowingAt(
        const core::UserId &subjectId, core::Timestamp at,
        const core::PageRequest &page = {}) const;
    [[nodiscard]] core::Page<core::User> findFollowersAt(
        const core::UserId &subjectId, core::Timestamp at,
        const core::PageRequest &page = {}) const;
    [[nodiscard]] core::Page<core::FollowPeriod> findHistory(
        const core::UserId &followerId, const core::UserId &followedId,
        const core::PageRequest &page = {}) const;

private:
    [[nodiscard]] core::Page<core::User> current(const core::UserId &subjectId,
                                                 bool outgoing,
                                                 const core::PageRequest &page) const;
    [[nodiscard]] core::Page<core::User> at(const core::UserId &subjectId,
                                            core::Timestamp timestamp, bool outgoing,
                                            const core::PageRequest &page) const;

    QSqlDatabase m_database;
};

} // namespace gramsleuth::db::repositories
