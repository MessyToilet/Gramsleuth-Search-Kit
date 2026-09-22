#pragma once

#include "core/types.h"
#include "db/ImportTypes.h"

#include <QSqlDatabase>

namespace gramsleuth::db {

class SqliteImporter final
{
public:
    explicit SqliteImporter(QSqlDatabase database);

    [[nodiscard]] SnapshotImportResult importSnapshot(const core::Snapshot &input,
                                                      core::Timestamp importedAt = -1);

private:
    QSqlDatabase m_database;
};

} // namespace gramsleuth::db
