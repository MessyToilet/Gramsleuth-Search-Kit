#pragma once

#include <QLatin1StringView>

namespace gramsleuth::design {

namespace color {
inline constexpr QLatin1StringView background{"#0A0E13"};
inline constexpr QLatin1StringView surface{"#11161C"};
inline constexpr QLatin1StringView surfaceRaised{"#171D24"};
inline constexpr QLatin1StringView border{"#2A333A"};
inline constexpr QLatin1StringView text{"#D8DEE9"};
inline constexpr QLatin1StringView textMuted{"#89939E"};
inline constexpr QLatin1StringView amber{"#C1963A"};
inline constexpr QLatin1StringView green{"#2FAE8E"};
inline constexpr QLatin1StringView blue{"#3A7BD5"};
inline constexpr QLatin1StringView danger{"#C74B50"};
} // namespace color

namespace metric {
inline constexpr int radius = 2;
inline constexpr int borderWidth = 1;
inline constexpr int railWidth = 184;
inline constexpr int controlHeight = 28;
inline constexpr int spacing = 8;
} // namespace metric

namespace typography {
inline constexpr QLatin1StringView interfaceFamily{"IBM Plex Sans"};
inline constexpr QLatin1StringView monoFamily{"JetBrains Mono"};
inline constexpr int interfacePointSize = 11;
inline constexpr int monoPointSize = 10;
} // namespace typography

} // namespace gramsleuth::design
