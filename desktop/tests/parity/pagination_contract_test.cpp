#include "contract_model.h"

#include <gtest/gtest.h>

using namespace gramsleuth::parity;

namespace {
const std::vector<int> values{1, 2, 3, 4, 5};
}

TEST(PaginationContract, ReturnsFirstPage)
{
    EXPECT_EQ(paginate(values, 2, 0).items, std::vector<int>({1, 2}));
}

TEST(PaginationContract, FetchesNPlusOneToSetHasMore)
{
    EXPECT_TRUE(paginate(values, 2, 0).hasMore);
}

TEST(PaginationContract, ReturnsSecondPage)
{
    EXPECT_EQ(paginate(values, 2, 2).items, std::vector<int>({3, 4}));
}

TEST(PaginationContract, LastPartialPageHasNoMore)
{
    const auto page = paginate(values, 2, 4);
    EXPECT_EQ(page.items, std::vector<int>({5}));
    EXPECT_FALSE(page.hasMore);
}

TEST(PaginationContract, ExactLastPageHasNoMore)
{
    EXPECT_FALSE(paginate(std::vector<int>{1, 2, 3, 4}, 2, 2).hasMore);
}

TEST(PaginationContract, OffsetAtEndReturnsEmptyPage)
{
    EXPECT_TRUE(paginate(values, 2, 5).items.empty());
}

TEST(PaginationContract, OffsetPastEndReturnsEmptyPage)
{
    EXPECT_TRUE(paginate(values, 2, 99).items.empty());
}

TEST(PaginationContract, PreservesPageMetadata)
{
    const auto page = paginate(values, 3, 1);
    EXPECT_EQ(page.limit, 3U);
    EXPECT_EQ(page.offset, 1U);
}

TEST(PaginationContract, RejectsZeroLimit)
{
    EXPECT_THROW(paginate(values, 0, 0), std::invalid_argument);
}

TEST(PaginationContract, RejectsLimitOverTwoHundred)
{
    EXPECT_THROW(paginate(values, 201, 0), std::invalid_argument);
}
