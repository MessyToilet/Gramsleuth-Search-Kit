#include "contract_model.h"

#include <gtest/gtest.h>

using namespace gramsleuth::parity;

TEST(WatermarkContract, AcceptsInitialZero)
{
    EXPECT_EQ(advanceWatermark(0, std::nullopt), 0);
}

TEST(WatermarkContract, AcceptsInitialPositiveValue)
{
    EXPECT_EQ(advanceWatermark(100, std::nullopt), 100);
}

TEST(WatermarkContract, RejectsNegativeValue)
{
    EXPECT_THROW(advanceWatermark(-1, std::nullopt), std::invalid_argument);
}

TEST(WatermarkContract, RequiresStrictIncrease)
{
    EXPECT_EQ(advanceWatermark(101, 100), 101);
}

TEST(WatermarkContract, RejectsEqualValue)
{
    EXPECT_THROW(advanceWatermark(100, 100), std::invalid_argument);
}

TEST(WatermarkContract, RejectsStaleValue)
{
    EXPECT_THROW(advanceWatermark(99, 100), std::invalid_argument);
}

TEST(WatermarkContract, ImportsNewContent)
{
    ImportLedger ledger;
    EXPECT_EQ(ledger.import("first", "hash-a", 100), ImportLedger::Status::Imported);
    EXPECT_EQ(ledger.watermark(), 100);
}

TEST(WatermarkContract, ReplaysIdenticalContent)
{
    ImportLedger ledger;
    ledger.import("first", "hash-a", 100);
    EXPECT_EQ(ledger.import("first", "hash-a", 100), ImportLedger::Status::Replayed);
}

TEST(WatermarkContract, RejectsImportIdCollision)
{
    ImportLedger ledger;
    ledger.import("first", "hash-a", 100);
    EXPECT_THROW(ledger.import("first", "hash-b", 200), std::invalid_argument);
}

TEST(WatermarkContract, ReplayDoesNotAdvanceOrDuplicateLedger)
{
    ImportLedger ledger;
    ledger.import("first", "hash-a", 100);
    ledger.import("first", "hash-a", 100);
    EXPECT_EQ(ledger.size(), 1U);
    EXPECT_EQ(ledger.watermark(), 100);
}
