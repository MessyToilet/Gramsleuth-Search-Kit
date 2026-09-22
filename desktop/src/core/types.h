#pragma once

#include <QJsonObject>
#include <QList>
#include <QString>

#include <cstdint>
#include <optional>
#include <stdexcept>

namespace gramsleuth::core {

using UserId = QString;
using Timestamp = std::int64_t;

[[nodiscard]] inline bool isValidUserId(const UserId &id) noexcept
{
    if (id.isEmpty()) {
        return false;
    }
    for (const QChar character : id) {
        if (character < QLatin1Char('0') || character > QLatin1Char('9')) {
            return false;
        }
    }
    return true;
}

[[nodiscard]] inline UserId validateUserId(UserId id)
{
    if (!isValidUserId(id)) {
        throw std::invalid_argument("user id must be a non-empty ASCII digit-only string");
    }
    return id;
}

struct SnapshotUser {
    UserId id;
    std::optional<QString> username;
    std::optional<QString> name;

    bool operator==(const SnapshotUser &) const = default;
};

struct CompleteRelationshipList {
    bool complete = true;
    QList<SnapshotUser> users;

    bool operator==(const CompleteRelationshipList &) const = default;
};

struct Snapshot {
    int schemaVersion = 1;
    QString importId;
    Timestamp snapshotAt = 0;
    SnapshotUser subject;
    CompleteRelationshipList following;
    CompleteRelationshipList followers;

    bool operator==(const Snapshot &) const = default;
};

struct User {
    UserId id;
    std::optional<QString> username;
    std::optional<QString> name;
    std::optional<QJsonObject> metadata;
    Timestamp firstSeenAt = 0;
    Timestamp lastSeenAt = 0;
    Timestamp updatedAt = 0;

    bool operator==(const User &) const = default;
};

struct FollowPeriod {
    std::int64_t periodId = 0;
    UserId followerId;
    UserId followedId;
    Timestamp firstSeenAt = 0;
    Timestamp lastSeenAt = 0;
    std::optional<Timestamp> endedAt;

    [[nodiscard]] constexpr bool contains(const Timestamp timestamp) const noexcept
    {
        return timestamp >= firstSeenAt && (!endedAt || timestamp < *endedAt);
    }

    bool operator==(const FollowPeriod &) const = default;
};

struct PageRequest {
    std::optional<int> limit;
    std::optional<int> offset;
};

template<typename T>
struct Page {
    QList<T> items;
    int limit = 0;
    int offset = 0;
    bool hasMore = false;
};

struct DirectedGraphEdge {
    UserId followerId;
    UserId followedId;

    bool operator==(const DirectedGraphEdge &) const = default;
};

struct GraphSnapshot {
    QList<User> users;
    QList<DirectedGraphEdge> edges;
};

struct GraphPage : Page<User> {
    QList<DirectedGraphEdge> edges;
};

struct FollowerChanges {
    std::optional<Timestamp> previousSnapshotAt;
    std::optional<Timestamp> currentSnapshotAt;
    QList<User> followedBy;
    QList<User> unfollowedBy;
};

enum class RelationshipDirection { Incoming, Outgoing };
enum class SetOperation { Union, Intersection, Difference };

} // namespace gramsleuth::core
