# v1.22.5 — 扫描数据保护与地区周重置 / Scan protection and regional weekly resets

## 中文

### 变化

- 修复 [Issue #2](https://github.com/Lianzy-Baimiao/WowAltBoard/issues/2)：外部同步把某账号的插件存档覆盖成少量角色时，看板保留该账号最后可信的数据，并持续显示保护提示；正常账号继续更新。角色数量不变但 GUID 被替换、账号存档缺失或损坏也受保护。主文件缺失或无效时会尝试游戏的 `.bak`。
- 首次升级安全读取现有看板资料建立可信状态；内容变化前保存去重快照，最多 8 份并限制总量。真实删角或迁移可在“设置 → 数据 → 数据源”确认接受；确认后存档又变化时必须重新核对。恢复步骤见 [扫描数据保护说明](scan-protection.md)。看板始终只读游戏文件；没有可信副本时，无法恢复之前已经丢失的角色资料。
- 周历史按各数据源记录的游戏重置时间分别保存，美服与国服不会共用一个周边界；“本周活跃”也按所属数据源判断。旧版混区历史在趋势视图中自动归组并保留最新采集记录。旧周保留数据不会写成新周进度，已结束的历史不再被后续扫描改写。多地区同时使用不会减少配置的历史保留周数。
- 补齐晋升毒液石的可选主表列、总量和背包数量；缺失背包字段时显示未知。增加 AlterEgo 接口声明过旧的提示，便于排查游戏更新后插件未加载的问题。

### 升级

- **v1.18.0 – v1.22.4**：设置 → 其他 → 应用更新 → 检查应用更新，安装 v1.22.5。本次包含扫描工具、界面和原生组件更新。
- **v1.17.3 及更早**：下载 **`WowAltBoard-v1.22.5.zip`**，退出程序并备份旧目录后覆盖应用文件；保留原有 `data/` 和 `tools/config.json`，不要用包内空配置覆盖个人配置。
- 普通用户无需安装 Node.js 或其他开发工具。完整包和应用内更新均包含扫描保护所需的 PowerShell/.NET 文件。

### 验证与范围

- 144 项基础测试及完整附加回归通过；扫描保护 48 项检查覆盖 11 → 2、2 → 1、空表、同数量换 GUID、来源缺失、连续异常、快照轮换、旧格式迁移、确认过期、跨周、美服/国服混用及首次升级保留旧历史。
- 中英文真实浏览器验证覆盖保护提示、详情旧数据标记、确认操作与物品总量/背包数量；桌面扫描桥接、应用更新回归、70 项国际化检查和 100 个变异锚点检查通过。
- WoW **12.1.7.71319**、AlterEgo **v1.6.9** 的本机存档隔离扫描：4 个来源、31 个不同角色 GUID，扫描与解析错误均为 0。未进行游戏内活动的全面实测。
- AlterEgo v1.6.9 仍声明旧接口；若游戏提示插件过期，请确认启用“加载过期插件”，登录后 `/reload` 或退出游戏写盘，再重新扫描。参考装备、排行榜和技能说明保留原采集日期，本次没有刷新参考数据。

## English

### Changes

- Fixes [Issue #2](https://github.com/Lianzy-Baimiao/WowAltBoard/issues/2): if external synchronization replaces an account's save with fewer characters, the board retains that account's last trusted data and keeps a visible warning. Healthy accounts continue updating. Replaced GUIDs, missing accounts and unreadable saves are also protected; a missing or invalid main file falls back to the game's `.bak` when available.
- Existing board data is safely migrated on the first upgraded scan. Content changes create deduplicated recovery snapshots with an eight-snapshot limit and a size budget. Intentional deletions or migrations can be accepted in Settings → Data → Sources; changed input invalidates the confirmation. The board never writes game files and cannot recover characters lost before any trusted copy existed.
- Weekly history and the activity filter use each source's own game-provided reset time, including simultaneous US and CN accounts. The trend view also regroups legacy mixed-region snapshots and retains the latest source capture. Preserved old progress is not promoted into a new week, ended weeks are not rewritten, and multiple regions do not halve the configured history span.
- Adds the optional Ascendant Venomstone column and preserves item totals and bag counts. Missing bag counts remain unknown. An outdated AlterEgo interface declaration now produces a diagnostic hint.

### Upgrading

- **v1.18.0 – v1.22.4**: Settings → Other → App updates → Check for updates, then install v1.22.5. This release updates the scanner, interface and native components.
- **v1.17.3 and older**: download **`WowAltBoard-v1.22.5.zip`**, exit the app, back up the old folder and overwrite application files. Keep the existing `data/` and `tools/config.json`; do not replace personal configuration with the package's empty configuration.
- No Node.js or development tools are required. Both distribution paths include the PowerShell/.NET scan-protection files.

### Verification and scope

- All 144 core tests and additional regression suites pass, including 48 scan-protection checks, first-upgrade legacy-history retention, regional weekly-history/activity checks, native scanning and application-update regressions, 70 i18n checks and 100 mutation anchors.
- Real-browser checks pass in Chinese and English for protection warnings, retained-data details, confirmation and item total/bag counts.
- An isolated scan of local **WoW 12.1.7.71319 / AlterEgo v1.6.9** saves reads 4 sources and 31 distinct character GUIDs with no scan or parse errors. This does not constitute exhaustive in-game activity testing.
- AlterEgo v1.6.9 still declares an older interface. If WoW disables it as outdated, enable loading outdated addons and save with `/reload` or logout before rescanning. Reference gear, rankings and spell descriptions retain their original collection dates; this release does not refresh those datasets.
