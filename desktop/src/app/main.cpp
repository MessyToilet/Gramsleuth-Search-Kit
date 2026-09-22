#include <QApplication>
#include <QLabel>

int main(int argc, char *argv[])
{
    QApplication application(argc, argv);
    QApplication::setApplicationName(QStringLiteral("Gramsleuth"));
    QApplication::setOrganizationName(QStringLiteral("Gramsleuth"));

    QLabel window(QStringLiteral("Gramsleuth Search Kit"));
    window.setMinimumSize(960, 640);
    window.setWindowTitle(QApplication::applicationName());
    window.show();

    return application.exec();
}
