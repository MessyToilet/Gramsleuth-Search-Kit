#include "db/Repositories/GraphRepository.h"

#include "db/Repositories/RepositoryUtils.h"

#include <QSet>
#include <QSqlError>
#include <QSqlQuery>

#include <stdexcept>
#include <utility>

namespace gramsleuth::db::repositories {

GraphRepository::GraphRepository(QSqlDatabase database) : m_database(std::move(database)) {}

core::GraphSnapshot GraphRepository::getAllCurrent() const
{
    core::GraphSnapshot graph;
    QSqlQuery users(m_database);
    if (!users.exec(QStringLiteral(
            "SELECT id, username, name, metadata, first_seen_at, last_seen_at, updated_at "
            "FROM users ORDER BY username IS NULL, username COLLATE NOCASE, id"))) {
        throw std::runtime_error(users.lastError().text().toStdString());
    }
    while (users.next()) graph.users.append(mapUser(users));

    QSqlQuery edges(m_database);
    if (!edges.exec(QStringLiteral(
            "SELECT follower_id, followed_id FROM follow_periods WHERE ended_at IS NULL "
            "ORDER BY follower_id, followed_id"))) {
        throw std::runtime_error(edges.lastError().text().toStdString());
    }
    while (edges.next()) graph.edges.append({edges.value(0).toString(), edges.value(1).toString()});
    return graph;
}

core::Page<core::User> GraphRepository::combineCurrentRelationships(
    const QList<core::UserId> &subjectIds, const core::RelationshipDirection direction,
    const core::SetOperation operation, const core::PageRequest &page) const
{
    validateSubjects(subjectIds, operation);
    const QString resultColumn = direction == core::RelationshipDirection::Outgoing
                                     ? QStringLiteral("followed_id") : QStringLiteral("follower_id");
    const QString subjectColumn = direction == core::RelationshipDirection::Outgoing
                                      ? QStringLiteral("follower_id") : QStringLiteral("followed_id");
    QString compoundOperator;
    switch (operation) {
    case core::SetOperation::Union: compoundOperator = QStringLiteral(" UNION "); break;
    case core::SetOperation::Intersection: compoundOperator = QStringLiteral(" INTERSECT "); break;
    case core::SetOperation::Difference: compoundOperator = QStringLiteral(" EXCEPT "); break;
    }
    QStringList selections;
    QVariantList parameters;
    for (const auto &subjectId : subjectIds) {
        selections.append(QStringLiteral(
            "SELECT %1 AS user_id FROM follow_periods WHERE %2 = ? AND ended_at IS NULL")
                              .arg(resultColumn, subjectColumn));
        parameters.append(subjectId);
    }
    const QString sql = QStringLiteral(R"(
        WITH result_ids AS (%1)
        SELECT u.id, u.username, u.name, u.metadata, u.first_seen_at, u.last_seen_at, u.updated_at
        FROM result_ids AS result JOIN users AS u ON u.id = result.user_id
        ORDER BY u.username IS NULL, u.username COLLATE NOCASE, u.id
    )").arg(selections.join(compoundOperator));
    return queryUserPage(m_database, sql, parameters, page);
}

core::GraphPage GraphRepository::combineCurrentGraph(
    const QList<core::UserId> &subjectIds, const core::RelationshipDirection direction,
    const core::SetOperation operation, const core::PageRequest &page) const
{
    const auto users = combineCurrentRelationships(subjectIds, direction, operation, page);
    core::GraphPage graph;
    graph.items = users.items;
    graph.limit = users.limit;
    graph.offset = users.offset;
    graph.hasMore = users.hasMore;
    if (users.items.isEmpty()) return graph;

    QStringList subjectMarks(subjectIds.size(), QStringLiteral("?"));
    QStringList resultMarks(users.items.size(), QStringLiteral("?"));
    const QString subjectColumn = direction == core::RelationshipDirection::Outgoing
                                      ? QStringLiteral("follower_id") : QStringLiteral("followed_id");
    const QString resultColumn = direction == core::RelationshipDirection::Outgoing
                                     ? QStringLiteral("followed_id") : QStringLiteral("follower_id");
    QSqlQuery query(m_database);
    query.prepare(QStringLiteral(
        "SELECT follower_id, followed_id FROM follow_periods WHERE ended_at IS NULL "
        "AND %1 IN (%2) AND %3 IN (%4) ORDER BY follower_id, followed_id")
                      .arg(subjectColumn, subjectMarks.join(QStringLiteral(", ")),
                           resultColumn, resultMarks.join(QStringLiteral(", "))));
    for (const auto &id : subjectIds) query.addBindValue(id);
    for (const auto &user : users.items) query.addBindValue(user.id);
    if (!query.exec()) {
        throw std::runtime_error(query.lastError().text().toStdString());
    }
    while (query.next()) graph.edges.append({query.value(0).toString(), query.value(1).toString()});
    return graph;
}

void GraphRepository::validateSubjects(const QList<core::UserId> &subjectIds,
                                       const core::SetOperation operation)
{
    const int minimum = operation == core::SetOperation::Union ? 1 : 2;
    if (subjectIds.size() < minimum || subjectIds.size() > 20) {
        throw std::invalid_argument("set operation requires between its minimum and 20 subjects");
    }
    QSet<core::UserId> unique;
    for (const auto &id : subjectIds) {
        validateId(id, "subjectId");
        unique.insert(id);
    }
    if (unique.size() != subjectIds.size()) {
        throw std::invalid_argument("set-operation subject IDs must be unique");
    }
}

} // namespace gramsleuth::db::repositories
