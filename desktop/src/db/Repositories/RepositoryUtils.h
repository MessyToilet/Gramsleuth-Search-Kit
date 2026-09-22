#pragma once

#include "core/types.h"

#include <QSqlDatabase>
#include <QSqlQuery>
#include <QVariantList>

namespace gramsleuth::db::repositories {

struct NormalizedPage {
    int limit;
    int offset;
};

inline constexpr int MaximumPageLimit = 200;

[[nodiscard]] NormalizedPage normalizePage(const core::PageRequest &request);
void validateId(const core::UserId &id, const char *fieldName = "userId");
void validateTimestamp(core::Timestamp timestamp, const char *fieldName = "timestamp");
[[nodiscard]] QString escapeLikePrefix(const QString &value);
[[nodiscard]] core::User mapUser(const QSqlQuery &query);
[[nodiscard]] core::Page<core::User> queryUserPage(QSqlDatabase database, const QString &sql,
                                                   const QVariantList &parameters,
                                                   const core::PageRequest &request);

} // namespace gramsleuth::db::repositories
