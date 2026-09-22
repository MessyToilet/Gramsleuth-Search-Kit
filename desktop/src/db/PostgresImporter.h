#pragma once

#include "core/types.h"
#include "db/ImportTypes.h"

namespace gramsleuth::db {

class PostgresProvider;

class PostgresImporter final
{
public:
    explicit PostgresImporter(PostgresProvider &provider);

    [[nodiscard]] SnapshotImportResult importSnapshot(const core::Snapshot &input,
                                                      core::Timestamp importedAt = -1);
    [[nodiscard]] static QString serializationSql();
    [[nodiscard]] static QString closureStrategy();

private:
    PostgresProvider &m_provider;
};

} // namespace gramsleuth::db
