#include "db/Repositories/GraphRepository.h"
#include "db/Repositories/RelationshipRepository.h"
#include "db/Repositories/UserRepository.h"
#include "db/SqliteProvider.h"

#include <QSqlError>
#include <QSqlQuery>
#include <QTemporaryDir>
#include <QtTest>

#include <memory>

using namespace gramsleuth;

namespace {
const QString Alice = QStringLiteral("10000000000000000001");
const QString Bob = QStringLiteral("20000000000000000002");
const QString Carol = QStringLiteral("30000000000000000003");
const QString David = QStringLiteral("40000000000000000004");
const QString Eve = QStringLiteral("50000000000000000005");
const QString Percent = QStringLiteral("60000000000000000006");

QStringList ids(const QList<core::User> &users)
{
    QStringList result;
    for (const auto &user : users) result.append(user.id);
    return result;
}

void execute(QSqlDatabase database, const QString &sql, const QVariantList &values)
{
    QSqlQuery query(database);
    QVERIFY2(query.prepare(sql), qPrintable(query.lastError().text()));
    for (const auto &value : values) query.addBindValue(value);
    QVERIFY2(query.exec(), qPrintable(query.lastError().text()));
}
}

class RepositoryParityTest final : public QObject
{
    Q_OBJECT

private slots:
    void initTestCase();
    void userLookupAndEscapedSearchMatchTypeScript();
    void paginationIsDeterministicWithNullUsernames();
    void historicalQueriesUseHalfOpenIntervals();
    void historyIsNewestFirst();
    void setOperationsAndGraphEdgesMatchTypeScript();
    void followerChangesUseAdjacentSnapshots();
    void invalidInputsAndCapsAreRejected();
    void strictSchemaRejectsInvalidRows();
    void completeGraphIsDeterministic();

private:
    QTemporaryDir m_directory;
    std::unique_ptr<db::SqliteProvider> m_provider;
};

void RepositoryParityTest::initTestCase()
{
    QVERIFY(m_directory.isValid());
    m_provider = std::make_unique<db::SqliteProvider>(
        m_directory.filePath(QStringLiteral("gramsleuth_test.sqlite")));
    m_provider->open();
    m_provider->migrate(1);
    const auto database = m_provider->database();

    const QString insertUser = QStringLiteral(
        "INSERT INTO users(id, username, name, metadata, first_seen_at, last_seen_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)");
    execute(database, insertUser, {Alice, QStringLiteral("alpha"), QStringLiteral("Alice Adams"),
                                   QStringLiteral("{\"rank\":1}"), 100, 400, 400});
    execute(database, insertUser, {Bob, QStringLiteral("beta"), QStringLiteral("Bob Brown"),
                                   QVariant(), 100, 400, 400});
    execute(database, insertUser, {Carol, QVariant(), QStringLiteral("Carol Clark"),
                                   QVariant(), 100, 400, 400});
    execute(database, insertUser, {David, QStringLiteral("delta"), QStringLiteral("David Davis"),
                                   QVariant(), 100, 400, 400});
    execute(database, insertUser, {Eve, QStringLiteral("echo"), QStringLiteral("Eve Evans"),
                                   QVariant(), 200, 400, 400});
    execute(database, insertUser, {Percent, QStringLiteral("percent"),
                                   QStringLiteral("Percent% Person"), QVariant(), 400, 400, 400});

    const QString insertPeriod = QStringLiteral(
        "INSERT INTO follow_periods(period_id, follower_id, followed_id, first_seen_at, "
        "last_seen_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)");
    execute(database, insertPeriod, {1, Alice, Bob, 100, 250, 300});
    execute(database, insertPeriod, {2, Alice, Bob, 400, 400, QVariant()});
    execute(database, insertPeriod, {3, Alice, Carol, 100, 400, QVariant()});
    execute(database, insertPeriod, {4, Alice, Eve, 200, 250, 300});
    execute(database, insertPeriod, {5, Alice, David, 400, 400, QVariant()});
    execute(database, insertPeriod, {6, Eve, Bob, 200, 400, QVariant()});
    execute(database, insertPeriod, {7, Eve, David, 200, 400, QVariant()});
    execute(database, insertPeriod, {8, David, Alice, 100, 100, 300});
    execute(database, insertPeriod, {9, Eve, Alice, 400, 400, QVariant()});

    const QString insertSnapshot = QStringLiteral(
        "INSERT INTO snapshot_imports(import_id, payload_hash, subject_id, direction, "
        "snapshot_at, imported_at) VALUES (?, ?, ?, 'followers', ?, ?)");
    const QString hash(64, QLatin1Char('a'));
    execute(database, insertSnapshot, {QStringLiteral("alice-100"), hash, Alice, 100, 101});
    execute(database, insertSnapshot, {QStringLiteral("alice-300"), hash, Alice, 300, 301});
    execute(database, insertSnapshot, {QStringLiteral("alice-400"), hash, Alice, 400, 401});
}

void RepositoryParityTest::userLookupAndEscapedSearchMatchTypeScript()
{
    db::repositories::UserRepository users(m_provider->database());
    QCOMPARE(users.findById(Alice)->id, Alice);
    QCOMPARE(users.findByUsername(QStringLiteral("BETA"))->id, Bob);
    QCOMPARE(ids(users.searchByNamePrefix(QStringLiteral("Car")).items), QStringList{Carol});
    QCOMPARE(ids(users.search(QStringLiteral("@alp")).items), QStringList{Alice});
    QCOMPARE(ids(users.search(QStringLiteral("100000")).items), QStringList{Alice});
    QCOMPARE(ids(users.searchByNamePrefix(QStringLiteral("Percent%")).items), QStringList{Percent});
    QVERIFY(!users.findById(QStringLiteral("99999999999999999999")));
}

void RepositoryParityTest::paginationIsDeterministicWithNullUsernames()
{
    db::repositories::RelationshipRepository relationships(m_provider->database());
    const auto first = relationships.findCurrentFollowing(Alice, {2, 0});
    const auto second = relationships.findCurrentFollowing(Alice, {2, 2});
    QCOMPARE(ids(first.items), (QStringList{Bob, David}));
    QVERIFY(first.hasMore);
    QCOMPARE(ids(second.items), QStringList{Carol});
    QVERIFY(!second.hasMore);
}

void RepositoryParityTest::historicalQueriesUseHalfOpenIntervals()
{
    db::repositories::RelationshipRepository relationships(m_provider->database());
    QCOMPARE(ids(relationships.findFollowingAt(Alice, 250).items),
             (QStringList{Bob, Eve, Carol}));
    QCOMPARE(ids(relationships.findFollowingAt(Alice, 300).items), QStringList{Carol});
    QCOMPARE(ids(relationships.findFollowingAt(Alice, 400).items),
             (QStringList{Bob, David, Carol}));
}

void RepositoryParityTest::historyIsNewestFirst()
{
    db::repositories::RelationshipRepository relationships(m_provider->database());
    const auto history = relationships.findHistory(Alice, Bob);
    QCOMPARE(history.items.size(), 2);
    QCOMPARE(history.items.at(0).firstSeenAt, 400);
    QVERIFY(!history.items.at(0).endedAt);
    QCOMPARE(history.items.at(1).firstSeenAt, 100);
    QVERIFY(history.items.at(1).endedAt && *history.items.at(1).endedAt == 300);
}

void RepositoryParityTest::setOperationsAndGraphEdgesMatchTypeScript()
{
    db::repositories::GraphRepository graph(m_provider->database());
    QCOMPARE(ids(graph.combineCurrentRelationships({Alice, Eve},
        core::RelationshipDirection::Outgoing, core::SetOperation::Union).items),
        (QStringList{Alice, Bob, David, Carol}));
    QCOMPARE(ids(graph.combineCurrentRelationships({Alice, Eve},
        core::RelationshipDirection::Outgoing, core::SetOperation::Intersection).items),
        (QStringList{Bob, David}));
    QCOMPARE(ids(graph.combineCurrentRelationships({Alice, Eve},
        core::RelationshipDirection::Outgoing, core::SetOperation::Difference).items),
        QStringList{Carol});
    const auto result = graph.combineCurrentGraph({Alice, Eve},
        core::RelationshipDirection::Outgoing, core::SetOperation::Intersection);
    QCOMPARE(result.edges.size(), 4);
    QVERIFY(result.edges.constFirst() == (core::DirectedGraphEdge{Alice, Bob}));
}

void RepositoryParityTest::followerChangesUseAdjacentSnapshots()
{
    db::repositories::RelationshipRepository relationships(m_provider->database());
    const auto changes = relationships.findFollowerChanges(Alice);
    QVERIFY(changes.previousSnapshotAt && *changes.previousSnapshotAt == 300);
    QVERIFY(changes.currentSnapshotAt && *changes.currentSnapshotAt == 400);
    QCOMPARE(ids(changes.followedBy), QStringList{Eve});
    QVERIFY(changes.unfollowedBy.isEmpty());
}

void RepositoryParityTest::invalidInputsAndCapsAreRejected()
{
    db::repositories::UserRepository users(m_provider->database());
    db::repositories::RelationshipRepository relationships(m_provider->database());
    db::repositories::GraphRepository graph(m_provider->database());
    QVERIFY_THROWS_EXCEPTION(std::invalid_argument, users.findById(QStringLiteral("not-an-id")));
    QVERIFY_THROWS_EXCEPTION(std::invalid_argument,
                             relationships.findCurrentFollowing(Alice, {201, 0}));
    QVERIFY_THROWS_EXCEPTION(std::invalid_argument,
        graph.combineCurrentRelationships({Alice, Alice}, core::RelationshipDirection::Outgoing,
                                          core::SetOperation::Intersection));
    QList<core::UserId> tooMany;
    for (int index = 1; index <= 21; ++index) tooMany.append(QString::number(index));
    QVERIFY_THROWS_EXCEPTION(std::invalid_argument,
        graph.combineCurrentRelationships(tooMany, core::RelationshipDirection::Outgoing,
                                          core::SetOperation::Union));
}

void RepositoryParityTest::strictSchemaRejectsInvalidRows()
{
    QSqlQuery invalidUser(m_provider->database());
    QVERIFY(!invalidUser.exec(QStringLiteral(
        "INSERT INTO users VALUES ('bad-id', NULL, NULL, NULL, 0, 0, 0)")));
    QSqlQuery selfEdge(m_provider->database());
    QVERIFY(!selfEdge.exec(QStringLiteral(
        "INSERT INTO follow_periods(follower_id, followed_id, first_seen_at, last_seen_at) "
        "VALUES ('10000000000000000001', '10000000000000000001', 1, 1)")));
}

void RepositoryParityTest::completeGraphIsDeterministic()
{
    db::repositories::GraphRepository graph(m_provider->database());
    const auto complete = graph.getAllCurrent();
    QCOMPARE(complete.users.size(), 6);
    QCOMPARE(complete.edges.size(), 6);
    QVERIFY(complete.edges.constFirst() == (core::DirectedGraphEdge{Alice, Bob}));
}

QTEST_GUILESS_MAIN(RepositoryParityTest)
#include "repository_parity_test.moc"
