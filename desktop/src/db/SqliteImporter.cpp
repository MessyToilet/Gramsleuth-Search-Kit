#include "db/SqliteImporter.h"

#include "db/Validator.h"

#include <QDateTime>
#include <QMap>
#include <QSet>
#include <QSqlError>
#include <QSqlQuery>

#include <stdexcept>
#include <utility>

namespace gramsleuth::db {
namespace {

[[noreturn]] void sqlError(const QSqlQuery &query)
{
    throw std::runtime_error(query.lastError().text().toStdString());
}

void execute(QSqlDatabase database, const QString &sql, const QVariantList &values = {})
{
    QSqlQuery query(database);
    if (!query.prepare(sql)) sqlError(query);
    for (const auto &value : values) query.addBindValue(value);
    if (!query.exec()) sqlError(query);
}

QList<core::SnapshotUser> collectUsers(const core::Snapshot &snapshot)
{
    QMap<core::UserId, core::SnapshotUser> byId;
    byId.insert(snapshot.subject.id, snapshot.subject);
    for (const auto &user : snapshot.following.users) byId.insert(user.id, user);
    for (const auto &user : snapshot.followers.users) byId.insert(user.id, user);
    return byId.values();
}

QList<core::SnapshotUser> reconcileUsernames(QSqlDatabase database,
                                             const QList<core::SnapshotUser> &users,
                                             const core::Timestamp snapshotAt)
{
    QList<core::SnapshotUser> effective;
    QSet<core::UserId> staleOwners;
    for (auto user : users) {
        if (!user.username) {
            effective.append(std::move(user));
            continue;
        }
        QSqlQuery owner(database);
        owner.prepare(QStringLiteral(
            "SELECT id, updated_at FROM users WHERE username = ? COLLATE NOCASE AND id <> ?"));
        owner.addBindValue(*user.username);
        owner.addBindValue(user.id);
        if (!owner.exec()) sqlError(owner);
        if (owner.next()) {
            if (owner.value(1).toLongLong() <= snapshotAt) {
                staleOwners.insert(owner.value(0).toString());
            } else {
                user.username.reset();
            }
        }
        effective.append(std::move(user));
    }
    for (const auto &id : staleOwners) {
        execute(database,
                QStringLiteral("UPDATE users SET username = NULL, updated_at = MAX(updated_at, ?) WHERE id = ?"),
                {snapshotAt, id});
    }
    return effective;
}

void upsertUsers(QSqlDatabase database, const QList<core::SnapshotUser> &users,
                 const core::Timestamp snapshotAt)
{
    const QString sql = QStringLiteral(R"(
        INSERT INTO users(id, username, name, metadata, first_seen_at, last_seen_at, updated_at)
        VALUES (?, ?, ?, NULL, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          username = CASE WHEN excluded.updated_at >= users.updated_at
                     THEN COALESCE(excluded.username, users.username) ELSE users.username END,
          name = CASE WHEN excluded.updated_at >= users.updated_at
                 THEN COALESCE(excluded.name, users.name) ELSE users.name END,
          first_seen_at = MIN(users.first_seen_at, excluded.first_seen_at),
          last_seen_at = MAX(users.last_seen_at, excluded.last_seen_at),
          updated_at = MAX(users.updated_at, excluded.updated_at)
    )");
    for (const auto &user : users) {
        execute(database, sql,
                {user.id,
                 user.username ? QVariant(*user.username) : QVariant(),
                 user.name ? QVariant(*user.name) : QVariant(),
                 snapshotAt, snapshotAt, snapshotAt});
    }
}

int refreshOrStart(QSqlDatabase database, const core::UserId &followerId,
                   const core::UserId &followedId, const core::Timestamp snapshotAt,
                   SnapshotImportResult &result)
{
    QSqlQuery refresh(database);
    refresh.prepare(QStringLiteral(
        "UPDATE follow_periods SET last_seen_at = ? WHERE follower_id = ? AND followed_id = ? AND ended_at IS NULL"));
    refresh.addBindValue(snapshotAt);
    refresh.addBindValue(followerId);
    refresh.addBindValue(followedId);
    if (!refresh.exec()) sqlError(refresh);
    if (refresh.numRowsAffected() > 0) {
        result.edgesRefreshed += static_cast<int>(refresh.numRowsAffected());
        return 0;
    }
    execute(database, QStringLiteral(
        "INSERT INTO follow_periods(follower_id, followed_id, first_seen_at, last_seen_at, ended_at) "
        "VALUES (?, ?, ?, ?, NULL)"),
        {followerId, followedId, snapshotAt, snapshotAt});
    ++result.periodsStarted;
    return 1;
}

void stageIds(QSqlDatabase database, const QList<core::SnapshotUser> &users)
{
    QSqlQuery setup(database);
    if (!setup.exec(QStringLiteral(
            "CREATE TEMP TABLE IF NOT EXISTS snapshot_ids(id TEXT PRIMARY KEY) WITHOUT ROWID"))) {
        sqlError(setup);
    }
    if (!setup.exec(QStringLiteral("DELETE FROM snapshot_ids"))) sqlError(setup);
    for (const auto &user : users) {
        execute(database, QStringLiteral("INSERT INTO snapshot_ids(id) VALUES (?)"), {user.id});
    }
}

void importDirection(QSqlDatabase database, const core::Snapshot &snapshot,
                     const bool following, SnapshotImportResult &result)
{
    const auto &users = following ? snapshot.following.users : snapshot.followers.users;
    stageIds(database, users);
    for (const auto &user : users) {
        if (following) refreshOrStart(database, snapshot.subject.id, user.id, snapshot.snapshotAt, result);
        else refreshOrStart(database, user.id, snapshot.subject.id, snapshot.snapshotAt, result);
    }
    QSqlQuery ended(database);
    ended.prepare(following
        ? QStringLiteral("UPDATE follow_periods SET ended_at = ? WHERE follower_id = ? AND ended_at IS NULL "
                         "AND NOT EXISTS (SELECT 1 FROM snapshot_ids s WHERE s.id = follow_periods.followed_id)")
        : QStringLiteral("UPDATE follow_periods SET ended_at = ? WHERE followed_id = ? AND ended_at IS NULL "
                         "AND NOT EXISTS (SELECT 1 FROM snapshot_ids s WHERE s.id = follow_periods.follower_id)"));
    ended.addBindValue(snapshot.snapshotAt);
    ended.addBindValue(snapshot.subject.id);
    if (!ended.exec()) sqlError(ended);
    result.periodsEnded += static_cast<int>(ended.numRowsAffected());
}

} // namespace

SqliteImporter::SqliteImporter(QSqlDatabase database) : m_database(std::move(database))
{
    if (!m_database.isValid() || !m_database.isOpen()
        || m_database.driverName() != QStringLiteral("QSQLITE")) {
        throw std::invalid_argument("SqliteImporter requires an open QSQLITE database");
    }
}

SnapshotImportResult SqliteImporter::importSnapshot(const core::Snapshot &input,
                                                    core::Timestamp importedAt)
{
    const auto snapshot = parseAndValidateSnapshot(canonicalSnapshotJson(input));
    if (importedAt < 0) importedAt = QDateTime::currentMSecsSinceEpoch();
    const QString payloadHash = hashSnapshot(snapshot);
    if (importedAt < 0) throw SnapshotValidationError("importedAt must be nonnegative.");

    QSqlQuery begin(m_database);
    if (!begin.exec(QStringLiteral("BEGIN IMMEDIATE"))) sqlError(begin);
    bool active = true;
    try {
        QSqlQuery existing(m_database);
        existing.prepare(QStringLiteral(
            "SELECT payload_hash, subject_id, direction, snapshot_at FROM snapshot_imports WHERE import_id = ?"));
        existing.addBindValue(snapshot.importId);
        if (!existing.exec()) sqlError(existing);
        if (existing.next()) {
            const bool replay = existing.value(0).toString() == payloadHash
                && existing.value(1).toString() == snapshot.subject.id
                && existing.value(2).toString() == QStringLiteral("both")
                && existing.value(3).toLongLong() == snapshot.snapshotAt;
            if (!replay) {
                throw SnapshotValidationError(
                    QStringLiteral("importId %1 was already used for different content.")
                        .arg(snapshot.importId).toStdString());
            }
            m_database.rollback();
            active = false;
            return {snapshot.importId, payloadHash, true, snapshot.snapshotAt};
        }

        QSqlQuery state(m_database);
        if (!state.exec(QStringLiteral(
                "SELECT last_snapshot_at FROM import_state WHERE singleton = 1"))) sqlError(state);
        if (state.next() && snapshot.snapshotAt <= state.value(0).toLongLong()) {
            throw SnapshotValidationError(
                QStringLiteral("snapshotAt %1 is not newer than watermark %2.")
                    .arg(snapshot.snapshotAt).arg(state.value(0).toLongLong()).toStdString());
        }

        const auto users = reconcileUsernames(m_database, collectUsers(snapshot), snapshot.snapshotAt);
        upsertUsers(m_database, users, snapshot.snapshotAt);
        SnapshotImportResult result{snapshot.importId, payloadHash, false, snapshot.snapshotAt};
        result.usersUpserted = users.size();
        importDirection(m_database, snapshot, true, result);
        importDirection(m_database, snapshot, false, result);
        execute(m_database, QStringLiteral(
            "INSERT INTO snapshot_imports(import_id, payload_hash, subject_id, direction, snapshot_at, imported_at) "
            "VALUES (?, ?, ?, 'both', ?, ?)"),
            {snapshot.importId, payloadHash, snapshot.subject.id, snapshot.snapshotAt, importedAt});
        execute(m_database, QStringLiteral(
            "INSERT INTO import_state(singleton, last_snapshot_at) VALUES (1, ?) "
            "ON CONFLICT(singleton) DO UPDATE SET last_snapshot_at = excluded.last_snapshot_at"),
            {snapshot.snapshotAt});
        if (!m_database.commit()) throw std::runtime_error(m_database.lastError().text().toStdString());
        active = false;
        return result;
    } catch (...) {
        if (active) m_database.rollback();
        throw;
    }
}

} // namespace gramsleuth::db
