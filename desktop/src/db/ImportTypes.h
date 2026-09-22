#pragma once

#include "core/types.h"

#include <QString>

#include <optional>

namespace gramsleuth::db {

struct ImportState {
    std::optional<core::Timestamp> lastSnapshotAt;
};

struct SnapshotImportResult {
    QString importId;
    QString payloadHash;
    bool replayed = false;
    core::Timestamp snapshotAt = 0;
    int usersUpserted = 0;
    int edgesRefreshed = 0;
    int periodsStarted = 0;
    int periodsEnded = 0;
};

} // namespace gramsleuth::db
