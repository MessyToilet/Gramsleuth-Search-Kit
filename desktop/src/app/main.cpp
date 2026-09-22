#include <QApplication>
#include <QFile>

#include "app/MainWindow.h"

int main(int argc, char *argv[])
{
    QApplication application(argc, argv);
    QApplication::setApplicationName(QStringLiteral("Gramsleuth"));
    QApplication::setOrganizationName(QStringLiteral("Gramsleuth"));

    QFile stylesheet(QStringLiteral(":/styles/app.qss"));
    if (stylesheet.open(QIODevice::ReadOnly | QIODevice::Text)) {
        application.setStyleSheet(QString::fromUtf8(stylesheet.readAll()));
    }

    gramsleuth::app::MainWindow window;
    window.show();

    return application.exec();
}
