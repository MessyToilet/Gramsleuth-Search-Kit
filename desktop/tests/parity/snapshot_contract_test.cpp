#include "contract_model.h"

#include <gtest/gtest.h>

using namespace gramsleuth::parity;

TEST(SnapshotContract, PreservesUnsigned64BitMaximumAsText)
{
    const User user{"18446744073709551615", "maximum", std::nullopt};
    EXPECT_EQ(normalizeUsers({user}).front().id, "18446744073709551615");
}

TEST(SnapshotContract, AcceptsLeadingZerosWithoutNumericCoercion)
{
    EXPECT_EQ(normalizeUsers({User{"000123", std::nullopt, std::nullopt}}).front().id,
              "000123");
}

TEST(SnapshotContract, RejectsEmptyId)
{
    EXPECT_THROW(normalizeUsers({User{"", std::nullopt, std::nullopt}}), std::invalid_argument);
}

TEST(SnapshotContract, RejectsSignedId)
{
    EXPECT_THROW(normalizeUsers({User{"-1", std::nullopt, std::nullopt}}), std::invalid_argument);
}

TEST(SnapshotContract, RejectsDecimalId)
{
    EXPECT_THROW(normalizeUsers({User{"1.0", std::nullopt, std::nullopt}}), std::invalid_argument);
}

TEST(SnapshotContract, RejectsWhitespaceInId)
{
    EXPECT_THROW(normalizeUsers({User{" 123", std::nullopt, std::nullopt}}), std::invalid_argument);
}

TEST(SnapshotContract, KeepsNullableIdentityFields)
{
    const auto users = normalizeUsers({User{"1", std::nullopt, std::nullopt}});
    EXPECT_FALSE(users.front().username.has_value());
    EXPECT_FALSE(users.front().name.has_value());
}

TEST(SnapshotContract, NormalizesAgreeingDuplicates)
{
    const User user{"1", "alpha", "Alice"};
    EXPECT_EQ(normalizeUsers({user, user}), std::vector<User>({user}));
}

TEST(SnapshotContract, RejectsConflictingUsername)
{
    EXPECT_THROW(normalizeUsers({User{"1", "alpha", "Alice"},
                                 User{"1", "changed", "Alice"}}),
                 std::invalid_argument);
}

TEST(SnapshotContract, RejectsConflictingName)
{
    EXPECT_THROW(normalizeUsers({User{"1", "alpha", "Alice"},
                                 User{"1", "alpha", "Changed"}}),
                 std::invalid_argument);
}
