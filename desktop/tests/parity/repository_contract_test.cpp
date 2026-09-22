#include "contract_model.h"

#include <gtest/gtest.h>

using namespace gramsleuth::parity;

TEST(RepositoryContract, UnionContainsEveryDistinctUser)
{
    EXPECT_EQ(combine({{"2", "3"}, {"2", "4"}}, SetOperation::Union),
              std::vector<std::string>({"2", "3", "4"}));
}

TEST(RepositoryContract, IntersectionContainsSharedUsers)
{
    EXPECT_EQ(combine({{"2", "3"}, {"2", "4"}}, SetOperation::Intersection),
              std::vector<std::string>({"2"}));
}

TEST(RepositoryContract, DifferenceIsSymmetricExclusiveMembership)
{
    EXPECT_EQ(combine({{"2", "3"}, {"2", "4"}}, SetOperation::Difference),
              std::vector<std::string>({"3", "4"}));
}

TEST(RepositoryContract, DuplicateInputDoesNotAffectCounts)
{
    EXPECT_EQ(combine({{"2", "2"}, {"2"}}, SetOperation::Intersection),
              std::vector<std::string>({"2"}));
}

TEST(RepositoryContract, ThreeWayIntersectionRequiresAllSubjects)
{
    EXPECT_EQ(combine({{"1", "2"}, {"2", "3"}, {"2", "4"}},
                      SetOperation::Intersection),
              std::vector<std::string>({"2"}));
}

TEST(RepositoryContract, EmptySubjectCollectionIsRejected)
{
    EXPECT_THROW(combine({}, SetOperation::Union), std::invalid_argument);
}

TEST(RepositoryContract, UsernameLookupIsCaseInsensitive)
{
    const std::vector<User> users{{"1", "Alpha", "Alice"}};
    EXPECT_EQ(findByUsername(users, "ALPHA")->id, "1");
}

TEST(RepositoryContract, MissingUsernameReturnsNoUser)
{
    const std::vector<User> users{{"1", std::nullopt, "Alice"}};
    EXPECT_FALSE(findByUsername(users, "alpha").has_value());
}

TEST(RepositoryContract, UsernameTransferClearsPreviousOwner)
{
    std::vector<User> users{{"1", "alpha", "Alice"}, {"2", std::nullopt, "Bob"}};
    transferUsername(users, "2", "alpha");
    EXPECT_FALSE(users[0].username.has_value());
    EXPECT_EQ(users[1].username, "alpha");
}

TEST(RepositoryContract, TextIdsRemainLexicallyDistinct)
{
    const std::vector<User> users{{"01", std::nullopt, std::nullopt},
                                  {"1", std::nullopt, std::nullopt}};
    EXPECT_EQ(normalizeUsers(users).size(), 2U);
}
