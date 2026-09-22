#include <QApplication>
#include <QFile>
#include <QLabel>

int main(int argc, char *argv[])
{
    QApplication application(argc, argv);
    QApplication::setApplicationName(QStringLiteral("Gramsleuth"));
    QApplication::setOrganizationName(QStringLiteral("Gramsleuth"));

    QFile stylesheet(QStringLiteral(":/styles/app.qss"));
    if (stylesheet.open(QIODevice::ReadOnly | QIODevice::Text)) {
        application.setStyleSheet(QString::fromUtf8(stylesheet.readAll()));
    }

    QLabel window(QStringLiteral("Gramsleuth Search Kit"));
    window.setMinimumSize(960, 640);
    window.setWindowTitle(QApplication::applicationName());
    window.show();

    return application.exec();
}
