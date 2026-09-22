#pragma once

#include <QString>

namespace gramsleuth::db {

class PostgresProvider;

struct TransferReport {
    int users = 0;
    int periods = 0;
    int imports = 0;
    int stateRows = 0;
};

class Transfer final
{
public:
    explicit Transfer(PostgresProvider &target);

    [[nodiscard]] TransferReport transferSqlite(const QString &sourcePath);
    [[nodiscard]] static TransferReport inspectSqlite(const QString &sourcePath);

private:
    PostgresProvider &m_target;
};

} // namespace gramsleuth::db
