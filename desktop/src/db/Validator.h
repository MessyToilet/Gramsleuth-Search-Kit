#pragma once

#include "core/types.h"

#include <QByteArray>
#include <QString>

#include <nlohmann/json_fwd.hpp>

#include <stdexcept>

namespace gramsleuth::db {

class SnapshotValidationError final : public std::invalid_argument
{
public:
    using std::invalid_argument::invalid_argument;
};

[[nodiscard]] core::Snapshot validateSnapshot(const nlohmann::json &input);
[[nodiscard]] core::Snapshot parseAndValidateSnapshot(const QByteArray &contents);
[[nodiscard]] QByteArray canonicalSnapshotJson(const core::Snapshot &snapshot);
[[nodiscard]] QString hashSnapshot(const core::Snapshot &snapshot);

} // namespace gramsleuth::db
