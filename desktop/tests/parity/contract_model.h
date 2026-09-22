#pragma once

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace gramsleuth::parity {

struct User {
    std::string id;
    std::optional<std::string> username;
    std::optional<std::string> name;

    bool operator==(const User &) const = default;
};

inline bool isUserId(const std::string &value)
{
    return !value.empty()
        && std::ranges::all_of(value, [](const unsigned char character) {
               return std::isdigit(character) != 0;
           });
}

inline std::vector<User> normalizeUsers(const std::vector<User> &users)
{
    std::vector<User> normalized;
    std::unordered_map<std::string, std::size_t> positions;
    for (const auto &user : users) {
        if (!isUserId(user.id)) {
            throw std::invalid_argument("user id must be a digit-only string");
        }
        const auto [iterator, inserted] = positions.emplace(user.id, normalized.size());
        if (inserted) {
            normalized.push_back(user);
        } else if (normalized.at(iterator->second) != user) {
            throw std::invalid_argument("duplicate id has conflicting records");
        }
    }
    return normalized;
}

inline std::int64_t advanceWatermark(const std::int64_t snapshotAt,
                                     const std::optional<std::int64_t> lastSnapshotAt)
{
    if (snapshotAt < 0) {
        throw std::invalid_argument("snapshotAt must be non-negative");
    }
    if (lastSnapshotAt && snapshotAt <= *lastSnapshotAt) {
        throw std::invalid_argument("snapshotAt is not newer than watermark");
    }
    return snapshotAt;
}

template<typename T>
struct Page {
    std::vector<T> items;
    std::size_t limit = 0;
    std::size_t offset = 0;
    bool hasMore = false;
};

template<typename T>
Page<T> paginate(const std::vector<T> &items, const std::size_t limit, const std::size_t offset)
{
    if (limit == 0 || limit > 200) {
        throw std::invalid_argument("limit must be between 1 and 200");
    }

    const auto begin = std::min(offset, items.size());
    const auto fetchedEnd = std::min(begin + limit + 1, items.size());
    std::vector<T> fetched(items.begin() + static_cast<std::ptrdiff_t>(begin),
                           items.begin() + static_cast<std::ptrdiff_t>(fetchedEnd));
    const bool hasMore = fetched.size() > limit;
    if (hasMore) {
        fetched.pop_back();
    }
    return {std::move(fetched), limit, offset, hasMore};
}

enum class SetOperation { Union, Intersection, Difference };

inline std::vector<std::string> combine(const std::vector<std::vector<std::string>> &sets,
                                        const SetOperation operation)
{
    if (sets.empty()) {
        throw std::invalid_argument("at least one subject is required");
    }

    std::map<std::string, std::size_t> counts;
    for (const auto &values : sets) {
        const std::unordered_set<std::string> unique(values.begin(), values.end());
        for (const auto &value : unique) {
            ++counts[value];
        }
    }

    std::vector<std::string> result;
    for (const auto &[value, count] : counts) {
        const bool selected = operation == SetOperation::Union
            || (operation == SetOperation::Intersection && count == sets.size())
            || (operation == SetOperation::Difference && count == 1);
        if (selected) {
            result.push_back(value);
        }
    }
    return result;
}

class ImportLedger
{
public:
    enum class Status { Imported, Replayed };

    Status import(const std::string &importId,
                  const std::string &contentHash,
                  const std::int64_t snapshotAt)
    {
        if (importId.empty()) {
            throw std::invalid_argument("importId is required");
        }
        if (const auto existing = m_hashes.find(importId); existing != m_hashes.end()) {
            if (existing->second != contentHash) {
                throw std::invalid_argument("importId already used for different content");
            }
            return Status::Replayed;
        }
        m_watermark = advanceWatermark(snapshotAt, m_watermark);
        m_hashes.emplace(importId, contentHash);
        return Status::Imported;
    }

    [[nodiscard]] std::optional<std::int64_t> watermark() const { return m_watermark; }
    [[nodiscard]] std::size_t size() const { return m_hashes.size(); }

private:
    std::unordered_map<std::string, std::string> m_hashes;
    std::optional<std::int64_t> m_watermark;
};

inline std::optional<User> findByUsername(const std::vector<User> &users,
                                          std::string username)
{
    std::ranges::transform(username, username.begin(), [](const unsigned char character) {
        return static_cast<char>(std::tolower(character));
    });
    const auto found = std::ranges::find_if(users, [&username](const User &user) {
        if (!user.username) {
            return false;
        }
        std::string candidate = *user.username;
        std::ranges::transform(candidate, candidate.begin(), [](const unsigned char character) {
            return static_cast<char>(std::tolower(character));
        });
        return candidate == username;
    });
    return found == users.end() ? std::nullopt : std::optional<User>(*found);
}

inline void transferUsername(std::vector<User> &users,
                             const std::string &newOwnerId,
                             const std::string &username)
{
    for (auto &user : users) {
        if (user.username == username && user.id != newOwnerId) {
            user.username.reset();
        }
        if (user.id == newOwnerId) {
            user.username = username;
        }
    }
}

} // namespace gramsleuth::parity
