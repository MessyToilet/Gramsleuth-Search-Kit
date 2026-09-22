#include <QCoreApplication>
#include <QtTest>

class SmokeTest final : public QObject
{
    Q_OBJECT

private slots:
    void applicationMetadataIsAvailable()
    {
        QCoreApplication::setApplicationName(QStringLiteral("Gramsleuth"));
        QCOMPARE(QCoreApplication::applicationName(), QStringLiteral("Gramsleuth"));
    }
};

QTEST_GUILESS_MAIN(SmokeTest)

#include "smoke_test.moc"
