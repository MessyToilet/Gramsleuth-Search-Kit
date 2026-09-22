#include "app/MainWindow.h"

#include "design/tokens.h"

#include <QAction>
#include <QButtonGroup>
#include <QCoreApplication>
#include <QFrame>
#include <QHBoxLayout>
#include <QKeySequence>
#include <QLabel>
#include <QPushButton>
#include <QStackedWidget>
#include <QVBoxLayout>

namespace gramsleuth::app {

MainWindow::MainWindow(QWidget *parent)
    : QMainWindow(parent)
{
    setObjectName(QStringLiteral("mainWindow"));
    setWindowTitle(tr("Gramsleuth Search Kit"));
    setMinimumSize(960, 640);

    auto *central = new QWidget(this);
    auto *shell = new QHBoxLayout(central);
    shell->setContentsMargins(design::metric::spacing,
                             design::metric::spacing,
                             design::metric::spacing,
                             design::metric::spacing);
    shell->setSpacing(design::metric::spacing);

    auto *rail = new QFrame(central);
    rail->setObjectName(QStringLiteral("navigationRail"));
    rail->setFixedWidth(design::metric::railWidth);
    auto *railLayout = new QVBoxLayout(rail);
    railLayout->setContentsMargins(8, 8, 8, 8);
    railLayout->setSpacing(6);

    auto *brand = new QLabel(tr("GRAMSLEUTH"), rail);
    brand->setObjectName(QStringLiteral("viewTitle"));
    railLayout->addWidget(brand);

    auto *buttonGroup = new QButtonGroup(this);
    buttonGroup->setExclusive(true);

    const auto makeNavigationButton = [rail, railLayout, buttonGroup](
                                          const QString &label,
                                          const QString &objectName,
                                          const int id) {
        auto *button = new QPushButton(label, rail);
        button->setObjectName(objectName);
        button->setCheckable(true);
        buttonGroup->addButton(button, id);
        railLayout->addWidget(button);
        return button;
    };

    m_displayButton = makeNavigationButton(
        tr("Display"), QStringLiteral("displayNavigationButton"), 0);
    m_scraperButton = makeNavigationButton(
        tr("Scraper"), QStringLiteral("scraperNavigationButton"), 1);
    m_settingsButton = makeNavigationButton(
        tr("Settings"), QStringLiteral("settingsNavigationButton"), 2);
    railLayout->addStretch(1);

    auto *diagnostics = new QFrame(rail);
    diagnostics->setObjectName(QStringLiteral("diagnosticsFooter"));
    auto *diagnosticsLayout = new QVBoxLayout(diagnostics);
    diagnosticsLayout->setContentsMargins(6, 6, 6, 6);
    diagnosticsLayout->setSpacing(4);

    auto *diagnosticLabel = new QLabel(tr("PROVIDER"), diagnostics);
    diagnosticLabel->setObjectName(QStringLiteral("diagnosticLabel"));
    diagnosticsLayout->addWidget(diagnosticLabel);

    m_providerBadge = new QLabel(diagnostics);
    m_providerBadge->setObjectName(QStringLiteral("providerBadge"));
    diagnosticsLayout->addWidget(m_providerBadge);

    m_requestIdLabel = new QLabel(diagnostics);
    m_requestIdLabel->setObjectName(QStringLiteral("requestIdLabel"));
    m_requestIdLabel->setTextInteractionFlags(Qt::TextSelectableByMouse);
    diagnosticsLayout->addWidget(m_requestIdLabel);
    railLayout->addWidget(diagnostics);

    m_views = new QStackedWidget(central);
    m_views->setObjectName(QStringLiteral("viewStack"));
    m_views->addWidget(createPage(
        tr("Display"), tr("Build, inspect, and search the relationship graph.")));
    m_views->addWidget(createPage(
        tr("Scraper"), tr("Collect snapshots and monitor queued work.")));
    m_views->addWidget(createPage(
        tr("Settings"), tr("Configure providers, storage, and diagnostics.")));

    shell->addWidget(rail);
    shell->addWidget(m_views, 1);
    setCentralWidget(central);

    connect(buttonGroup, &QButtonGroup::idClicked, this, [this](const int id) {
        navigateTo(static_cast<View>(id));
    });

    createActions();
    setDiagnostics(QStringLiteral("LOCAL SQLITE"), {});
    navigateTo(View::Display);
}

MainWindow::View MainWindow::currentView() const noexcept
{
    return static_cast<View>(m_views->currentIndex());
}

QString MainWindow::providerText() const
{
    return m_providerBadge->text();
}

QString MainWindow::requestId() const
{
    return m_requestIdLabel->property("requestId").toString();
}

void MainWindow::navigateTo(const View view)
{
    const int index = static_cast<int>(view);
    if (index < 0 || index >= m_views->count()) {
        return;
    }

    const bool changed = m_views->currentIndex() != index;
    m_views->setCurrentIndex(index);
    m_displayButton->setChecked(view == View::Display);
    m_scraperButton->setChecked(view == View::Scraper);
    m_settingsButton->setChecked(view == View::Settings);

    if (changed) {
        emit currentViewChanged(view);
    }
}

void MainWindow::setDiagnostics(const QString &provider, const QString &requestId)
{
    m_providerBadge->setText(provider.trimmed().isEmpty()
                                 ? tr("UNAVAILABLE")
                                 : provider.trimmed().toUpper());
    m_requestIdLabel->setProperty("requestId", requestId);
    m_requestIdLabel->setText(requestId.isEmpty()
                                  ? tr("request: -")
                                  : tr("request: %1").arg(requestId));
}

QWidget *MainWindow::createPage(const QString &title, const QString &description)
{
    auto *page = new QWidget(m_views);
    auto *layout = new QVBoxLayout(page);
    layout->setContentsMargins(16, 12, 16, 16);
    layout->setSpacing(8);

    auto *heading = new QLabel(title, page);
    heading->setObjectName(QStringLiteral("viewTitle"));
    layout->addWidget(heading);

    auto *summary = new QLabel(description, page);
    summary->setWordWrap(true);
    layout->addWidget(summary);
    layout->addStretch(1);
    return page;
}

void MainWindow::createActions()
{
    const auto addShortcut = [this](const QKeySequence &shortcut, const auto callback) {
        auto *action = new QAction(this);
        action->setShortcut(shortcut);
        action->setShortcutContext(Qt::ApplicationShortcut);
        connect(action, &QAction::triggered, this, callback);
        addAction(action);
    };

    addShortcut(QKeySequence(Qt::CTRL | Qt::Key_1),
                [this] { navigateTo(View::Display); });
    addShortcut(QKeySequence(Qt::CTRL | Qt::Key_2),
                [this] { navigateTo(View::Scraper); });
    addShortcut(QKeySequence(Qt::CTRL | Qt::Key_3),
                [this] { navigateTo(View::Settings); });
    addShortcut(QKeySequence::Quit, [] { QCoreApplication::quit(); });
}

} // namespace gramsleuth::app
