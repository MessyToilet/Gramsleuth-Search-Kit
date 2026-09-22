#include "app/MainWindow.h"

#include <QPushButton>
#include <QSignalSpy>
#include <QtTest>

using gramsleuth::app::MainWindow;

class MainWindowTest final : public QObject
{
    Q_OBJECT

private slots:
    void startsOnDisplay()
    {
        MainWindow window;
        QCOMPARE(window.currentView(), MainWindow::View::Display);
        QVERIFY(window.findChild<QPushButton *>(
                    QStringLiteral("displayNavigationButton"))->isChecked());
    }

    void railButtonsNavigate()
    {
        MainWindow window;
        window.show();
        QSignalSpy changed(&window, &MainWindow::currentViewChanged);

        auto *scraper = window.findChild<QPushButton *>(
            QStringLiteral("scraperNavigationButton"));
        QVERIFY(scraper);
        QTest::mouseClick(scraper, Qt::LeftButton);

        QCOMPARE(window.currentView(), MainWindow::View::Scraper);
        QCOMPARE(changed.count(), 1);
    }

    void keyboardShortcutsNavigate()
    {
        MainWindow window;
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));

        QTest::keyClick(&window, Qt::Key_3, Qt::ControlModifier);
        QTRY_COMPARE(window.currentView(), MainWindow::View::Settings);
        QTest::keyClick(&window, Qt::Key_1, Qt::ControlModifier);
        QTRY_COMPARE(window.currentView(), MainWindow::View::Display);
    }

    void diagnosticsAreUpdated()
    {
        MainWindow window;
        window.setDiagnostics(QStringLiteral("postgresql"), QStringLiteral("req-42"));
        QCOMPARE(window.providerText(), QStringLiteral("POSTGRESQL"));
        QCOMPARE(window.requestId(), QStringLiteral("req-42"));
    }
};

QTEST_MAIN(MainWindowTest)

#include "main_window_test.moc"
