#include "db/Validator.h"

#include <QtTest>

using namespace gramsleuth;

class ValidatorTest final : public QObject
{
    Q_OBJECT

private slots:
    void rejectsNumericIdsAndIncompleteLists();
    void normalizesDuplicatesAndOrdering();
    void rejectsConflictsSelfEdgesAndUnknownFields();
    void hashIsOrderIndependent();
};

static QByteArray snapshot(QByteArray following = "[]", QByteArray followers = "[]")
{
    return QByteArray(R"({"schemaVersion":1,"importId":"fixture","snapshotAt":100,
        "subject":{"id":"100","username":"subject","name":"Subject"},
        "following":{"complete":true,"users":)") + following
        + QByteArray(R"(},"followers":{"complete":true,"users":)") + followers + "}}";
}

void ValidatorTest::rejectsNumericIdsAndIncompleteLists()
{
    QVERIFY_THROWS_EXCEPTION(db::SnapshotValidationError,
        db::parseAndValidateSnapshot(snapshot().replace("\"100\"", "100")));
    QVERIFY_THROWS_EXCEPTION(db::SnapshotValidationError,
        db::parseAndValidateSnapshot(snapshot().replace("\"complete\":true", "\"complete\":false")));
}

void ValidatorTest::normalizesDuplicatesAndOrdering()
{
    const QByteArray user = R"({"id":"300","username":"three","name":null})";
    const QByteArray earlier = R"({"id":"200","username":null,"name":"Two"})";
    const auto result = db::parseAndValidateSnapshot(
        snapshot(QByteArray("[") + user + "," + earlier + "," + user + "]"));
    QCOMPARE(result.following.users.size(), 2);
    QCOMPARE(result.following.users.at(0).id, QStringLiteral("200"));
    QCOMPARE(result.following.users.at(1).id, QStringLiteral("300"));
}

void ValidatorTest::rejectsConflictsSelfEdgesAndUnknownFields()
{
    QVERIFY_THROWS_EXCEPTION(db::SnapshotValidationError,
        db::parseAndValidateSnapshot(snapshot(
            R"([{"id":"200","username":"a","name":null},{"id":"200","username":"b","name":null}])")));
    QVERIFY_THROWS_EXCEPTION(db::SnapshotValidationError,
        db::parseAndValidateSnapshot(snapshot(R"([{"id":"100","username":"subject","name":"Subject"}])")));
    QVERIFY_THROWS_EXCEPTION(db::SnapshotValidationError,
        db::parseAndValidateSnapshot(snapshot().replace("\"snapshotAt\":100", "\"snapshotAt\":100,\"extra\":1")));
}

void ValidatorTest::hashIsOrderIndependent()
{
    const QByteArray firstUser = R"({"id":"200","username":"two","name":null})";
    const QByteArray secondUser = R"({"id":"300","username":"three","name":null})";
    const auto first = db::parseAndValidateSnapshot(
        snapshot(QByteArray("[") + firstUser + "," + secondUser + "]"));
    const auto second = db::parseAndValidateSnapshot(
        snapshot(QByteArray("[") + secondUser + "," + firstUser + "]"));
    QCOMPARE(db::hashSnapshot(first), db::hashSnapshot(second));
    QCOMPARE(db::hashSnapshot(first).size(), 64);
}

QTEST_GUILESS_MAIN(ValidatorTest)
#include "validator_test.moc"
