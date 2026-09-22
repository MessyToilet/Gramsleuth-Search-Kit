#pragma once

#include "core/types.h"

#include <QSqlDatabase>

namespace gramsleuth::db::repositories {

class UserRepository final
{
public:
    explicit UserRepository(QSqlDatabase database);

    [[nodiscard]] std::optional<core::User> findById(const core::UserId &id) const;
    [[nodiscard]] std::optional<core::User> findByUsername(const QString &username) const;
    [[nodiscard]] core::Page<core::User> searchByNamePrefix(
        const QString &prefix, const core::PageRequest &page = {}) const;
    [[nodiscard]] core::Page<core::User> search(
        const QString &value, const core::PageRequest &page = {}) const;

private:
    QSqlDatabase m_database;
};

} // namespace gramsleuth::db::repositories
