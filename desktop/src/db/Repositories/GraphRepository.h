#pragma once

#include "core/types.h"

#include <QSqlDatabase>

namespace gramsleuth::db::repositories {

class GraphRepository final
{
public:
    explicit GraphRepository(QSqlDatabase database);

    [[nodiscard]] core::GraphSnapshot getAllCurrent() const;
    [[nodiscard]] core::Page<core::User> combineCurrentRelationships(
        const QList<core::UserId> &subjectIds, core::RelationshipDirection direction,
        core::SetOperation operation, const core::PageRequest &page = {}) const;
    [[nodiscard]] core::GraphPage combineCurrentGraph(
        const QList<core::UserId> &subjectIds, core::RelationshipDirection direction,
        core::SetOperation operation, const core::PageRequest &page = {}) const;

private:
    static void validateSubjects(const QList<core::UserId> &subjectIds,
                                 core::SetOperation operation);
    QSqlDatabase m_database;
};

} // namespace gramsleuth::db::repositories
