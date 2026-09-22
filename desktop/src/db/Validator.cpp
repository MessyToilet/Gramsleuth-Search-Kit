#include "db/Validator.h"

#include <QCryptographicHash>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <map>
#include <set>
#include <string>

namespace gramsleuth::db {
namespace {

using Json = nlohmann::json;
using OrderedJson = nlohmann::ordered_json;

[[noreturn]] void invalid(const std::string &message)
{
    throw SnapshotValidationError(message);
}

void expectObject(const Json &value, const std::string &path)
{
    if (!value.is_object()) invalid(path + " must be an object.");
}

void rejectUnknown(const Json &value, const std::set<std::string> &allowed,
                   const std::string &path)
{
    for (const auto &[key, unused] : value.items()) {
        Q_UNUSED(unused)
        if (!allowed.contains(key)) {
            invalid(path + "." + key + " is not part of schema version 1.");
        }
    }
}

std::optional<QString> nullableString(const Json &object, const char *key,
                                      const std::string &path)
{
    if (!object.contains(key)) invalid(path + " is required.");
    const auto &value = object.at(key);
    if (value.is_null()) return std::nullopt;
    if (!value.is_string()) invalid(path + " must be a string or null.");
    return QString::fromUtf8(value.get_ref<const std::string &>());
}

core::SnapshotUser parseUser(const Json &value, const std::string &path)
{
    expectObject(value, path);
    rejectUnknown(value, {"id", "username", "name"}, path);
    if (!value.contains("id") || !value.at("id").is_string()) {
        invalid(path + ".id must be a nonempty, digit-only JSON string.");
    }
    core::SnapshotUser user;
    user.id = QString::fromUtf8(value.at("id").get_ref<const std::string &>());
    if (!core::isValidUserId(user.id)) {
        invalid(path + ".id must be a nonempty, digit-only JSON string.");
    }
    user.username = nullableString(value, "username", path + ".username");
    user.name = nullableString(value, "name", path + ".name");
    if (user.username && user.username->trimmed().isEmpty()) {
        invalid(path + ".username must not be empty when provided.");
    }
    return user;
}

core::CompleteRelationshipList parseList(const Json &value, const std::string &path)
{
    expectObject(value, path);
    rejectUnknown(value, {"complete", "users"}, path);
    if (!value.contains("complete") || !value.at("complete").is_boolean()
        || !value.at("complete").get<bool>()) {
        invalid(path + ".complete must be true; incomplete lists cannot be imported authoritatively.");
    }
    if (!value.contains("users") || !value.at("users").is_array()) {
        invalid(path + ".users must be an array.");
    }
    std::map<QString, core::SnapshotUser> users;
    std::size_t index = 0;
    for (const auto &entry : value.at("users")) {
        auto user = parseUser(entry, path + ".users[" + std::to_string(index++) + "]");
        const auto prior = users.find(user.id);
        if (prior != users.end() && prior->second != user) {
            invalid(path + ".users contains conflicting records for ID "
                    + user.id.toStdString() + ".");
        }
        users.insert_or_assign(user.id, std::move(user));
    }
    core::CompleteRelationshipList result;
    for (auto &[id, user] : users) {
        Q_UNUSED(id)
        result.users.append(std::move(user));
    }
    return result;
}

OrderedJson userJson(const core::SnapshotUser &user)
{
    OrderedJson result;
    result["id"] = user.id.toStdString();
    result["username"] = user.username ? OrderedJson(user.username->toStdString()) : OrderedJson(nullptr);
    result["name"] = user.name ? OrderedJson(user.name->toStdString()) : OrderedJson(nullptr);
    return result;
}

OrderedJson listJson(const core::CompleteRelationshipList &list)
{
    OrderedJson result;
    result["complete"] = true;
    result["users"] = OrderedJson::array();
    for (const auto &user : list.users) result["users"].push_back(userJson(user));
    return result;
}

} // namespace

core::Snapshot validateSnapshot(const nlohmann::json &input)
{
    expectObject(input, "snapshot");
    rejectUnknown(input, {"schemaVersion", "importId", "snapshotAt", "subject", "following", "followers"},
                  "snapshot");
    if (!input.contains("schemaVersion") || !input.at("schemaVersion").is_number_integer()
        || input.at("schemaVersion").get<int>() != 1) {
        invalid("snapshot.schemaVersion must equal 1.");
    }
    if (!input.contains("importId") || !input.at("importId").is_string()) {
        invalid("snapshot.importId must be a nonempty string.");
    }
    const QString importId = QString::fromUtf8(input.at("importId").get_ref<const std::string &>());
    if (importId.trimmed().isEmpty()) invalid("snapshot.importId must be a nonempty string.");
    if (!input.contains("snapshotAt") || !input.at("snapshotAt").is_number_integer()) {
        invalid("snapshot.snapshotAt must be a safe, nonnegative integer.");
    }
    const auto snapshotAt = input.at("snapshotAt").get<std::int64_t>();
    constexpr std::int64_t JavaScriptSafeInteger = 9007199254740991LL;
    if (snapshotAt < 0 || snapshotAt > JavaScriptSafeInteger) {
        invalid("snapshot.snapshotAt must be a safe, nonnegative integer.");
    }
    if (!input.contains("subject") || !input.contains("following") || !input.contains("followers")) {
        invalid("snapshot must contain subject, following, and followers.");
    }

    core::Snapshot snapshot{1, importId, snapshotAt,
                            parseUser(input.at("subject"), "snapshot.subject"),
                            parseList(input.at("following"), "snapshot.following"),
                            parseList(input.at("followers"), "snapshot.followers")};
    std::map<QString, core::SnapshotUser> users;
    std::map<QString, QString> usernameOwners;
    QList<core::SnapshotUser> all{snapshot.subject};
    all.append(snapshot.following.users);
    all.append(snapshot.followers.users);
    for (const auto &user : all) {
        const auto prior = users.find(user.id);
        if (prior != users.end() && prior->second != user) {
            invalid("Snapshot contains conflicting records for ID " + user.id.toStdString() + ".");
        }
        users.insert_or_assign(user.id, user);
        if (user.username) {
            const QString normalized = user.username->toLower();
            const auto owner = usernameOwners.find(normalized);
            if (owner != usernameOwners.end() && owner->second != user.id) {
                invalid("Username " + user.username->toStdString() + " is claimed by both "
                        + owner->second.toStdString() + " and " + user.id.toStdString() + ".");
            }
            usernameOwners.insert_or_assign(normalized, user.id);
        }
    }
    if (users.contains(snapshot.subject.id) &&
        std::any_of(snapshot.following.users.cbegin(), snapshot.following.users.cend(),
                    [&](const auto &user) { return user.id == snapshot.subject.id; })) {
        invalid("The subject cannot appear in its own following list.");
    }
    if (std::any_of(snapshot.followers.users.cbegin(), snapshot.followers.users.cend(),
                    [&](const auto &user) { return user.id == snapshot.subject.id; })) {
        invalid("The subject cannot appear in its own followers list.");
    }
    return snapshot;
}

core::Snapshot parseAndValidateSnapshot(const QByteArray &contents)
{
    try {
        return validateSnapshot(nlohmann::json::parse(contents.constData(),
                                                       contents.constData() + contents.size()));
    } catch (const nlohmann::json::exception &error) {
        throw SnapshotValidationError(std::string("snapshot is not valid JSON: ") + error.what());
    }
}

QByteArray canonicalSnapshotJson(const core::Snapshot &snapshot)
{
    OrderedJson result;
    result["schemaVersion"] = 1;
    result["importId"] = snapshot.importId.toStdString();
    result["snapshotAt"] = snapshot.snapshotAt;
    result["subject"] = userJson(snapshot.subject);
    result["following"] = listJson(snapshot.following);
    result["followers"] = listJson(snapshot.followers);
    return QByteArray::fromStdString(result.dump());
}

QString hashSnapshot(const core::Snapshot &snapshot)
{
    return QString::fromLatin1(QCryptographicHash::hash(canonicalSnapshotJson(snapshot),
                                                        QCryptographicHash::Sha256).toHex());
}

} // namespace gramsleuth::db
