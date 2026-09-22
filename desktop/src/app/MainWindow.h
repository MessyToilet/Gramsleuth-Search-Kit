#pragma once

#include <QMainWindow>

class QLabel;
class QPushButton;
class QStackedWidget;

namespace gramsleuth::app {

class MainWindow final : public QMainWindow
{
    Q_OBJECT

public:
    enum class View {
        Display = 0,
        Scraper,
        Settings
    };
    Q_ENUM(View)

    explicit MainWindow(QWidget *parent = nullptr);

    [[nodiscard]] View currentView() const noexcept;
    [[nodiscard]] QString providerText() const;
    [[nodiscard]] QString requestId() const;

public slots:
    void navigateTo(View view);
    void setDiagnostics(const QString &provider, const QString &requestId);

signals:
    void currentViewChanged(gramsleuth::app::MainWindow::View view);

private:
    QWidget *createPage(const QString &title, const QString &description);
    void createActions();

    QStackedWidget *m_views = nullptr;
    QPushButton *m_displayButton = nullptr;
    QPushButton *m_scraperButton = nullptr;
    QPushButton *m_settingsButton = nullptr;
    QLabel *m_providerBadge = nullptr;
    QLabel *m_requestIdLabel = nullptr;
};

} // namespace gramsleuth::app
