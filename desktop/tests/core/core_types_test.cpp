#include "core/types.h"

#include <QtTest>

using namespace gramsleuth::core;

class CoreTypesTest final : public QObject
{
    Q_OBJECT

private slots:
    void containsUsesHalfOpenInterval()
    {
        const FollowPeriod period{
            .periodId = 1,
            .followerId = QStringLiteral("100"),
            .followedId = QStringLiteral("200"),
            .firstSeenAt = 10,
            .lastSeenAt = 19,
            .endedAt = 20,
        };

        QVERIFY(!period.contains(9));
        QVERIFY(period.contains(10));
        QVERIFY(period.contains(19));
        QVERIFY(!period.contains(20));
    }

    void activePeriodHasNoUpperBound()
    {
        const FollowPeriod period{
            .periodId = 1,
            .followerId = QStringLiteral("100"),
            .followedId = QStringLiteral("200"),
            .firstSeenAt = 10,
            .lastSeenAt = 10,
            .endedAt = std::nullopt,
        };

        QVERIFY(period.contains(10));
        QVERIFY(period.contains(9'000'000));
    }

    void validatesTextIdsWithoutNumericConversion()
    {
        const UserId maximum = QStringLiteral("18446744073709551615");
        QCOMPARE(validateUserId(maximum), maximum);
        QCOMPARE(validateUserId(QStringLiteral("0001")), QStringLiteral("0001"));
    }

    void rejectsNonDigitIds()
    {
        QVERIFY(!isValidUserId(QString{}));
        QVERIFY(!isValidUserId(QStringLiteral("-1")));
        QVERIFY(!isValidUserId(QStringLiteral("12a")));
        QVERIFY_THROWS_EXCEPTION(std::invalid_argument,
                                 validateUserId(QStringLiteral("12a")));
    }
};

QTEST_GUILESS_MAIN(CoreTypesTest)

#include "core_types_test.moc"
