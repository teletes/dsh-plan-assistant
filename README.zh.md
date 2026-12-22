# dsh-plan-assistant · 计划助手

[![npm](https://img.shields.io/npm/v/dsh-plan-assistant)](https://www.npmjs.com/package/dsh-plan-assistant)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-%E2%89%A5%200.2.2--rc.5-4176e6)](https://github.com/deepseek-ai/deepseek-harness)

**装在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 侧栏里的计划与待办面板，还有一个和你一起做计划的 agent。** 一行话排好一件事，拖一下就改期，一句话目标拆成一步步的计划，窗口关着也能准时提醒；在任何应用里按 `Alt+Space`，就能随手记下一条。

[English](README.md) · [完整功能说明](docs/DETAIL.zh.md) · [更新日志](CHANGELOG.md)

![左侧栏的「计划」入口与计划面板](docs/screenshots/hero.png)

## 先看图

| **今天 · 时间轴** | **今天 · 四象限** |
|---|---|
| [![今天页签的时间轴布局](docs/screenshots/today-timeline.png)](docs/screenshots/today-timeline.png) | [![今天页签的四象限布局](docs/screenshots/today-quadrant.png)](docs/screenshots/today-quadrant.png) |
| 当天的时间块挂在时刻轴上，顶部是周条，逾期的事收进带「→ 明天」的分诊卡，置顶的排在最上面。 | 同一天的 2×2 艾森豪威尔矩阵——把一行拖进某个象限，就设好了它的优先级。 |

| **日历** | **计划** |
|---|---|
| [![日历页签](docs/screenshots/calendar.png)](docs/screenshots/calendar.png) | [![计划页签](docs/screenshots/plans.png)](docs/screenshots/plans.png) |
| 月视图。把待办拖到另一天就改了期，钟点保持不变。 | 带截止时间和定时步骤的多天目标；步骤全部完成，计划才算完成。 |

| **统计** | **全部** |
|---|---|
| [![统计页签](docs/screenshots/stats.png)](docs/screenshots/stats.png) | [![全部页签](docs/screenshots/all.png)](docs/screenshots/all.png) |
| 周 / 月 / 年的完成统计：完成率、准时率、连续天数、趋势和洞察。 | 全部待办，带搜索、筛选、markdown / JSON 导入、ICS / JSON 导出和可恢复的回收站。 |

| **随处呼出 · `Alt+Space`** | **随处呼出 · 起草计划** |
|---|---|
| [![在任何应用里按 Alt+Space 呼出的快速捕获窗口](docs/screenshots/quick-capture.png)](docs/screenshots/quick-capture.png) | [![快速捕获窗口的计划模式，显示计划生成进度](docs/screenshots/quick-plan.png)](docs/screenshots/quick-plan.png) |
| 在任何应用里按 `Alt+Space` 呼出的小窗：输入一行，解析成可逐个删掉的 chip，回车即存；下方是精简的「今天」。 | 切到「计划」，输入一句目标并回车：小窗实时显示计划生成器进行到哪一步，草稿回面板确认后才写入。 |

## 它能帮你做什么

- **一行话安排今天。** 按 `N`，输入 `明天 15:00-16:00 整理 Redis 缓存穿透笔记 p1 #面试 备注：带上那篇文章`——日期、时间块、优先级、标签和备注会解析成一个个 chip，保存前可以逐个改正。数字日期和时刻不限语言：`12/26 15:00-16:00 Sort Redis notes p1 #interview note: bring the article`。
- **在任何应用里随手记。** 按 `Alt+Space` 呼出一个小窗，输入一行，回车——不必切回 DSH。在小窗里切到「计划」、输入一句目标，计划生成器就在后台开始起草，进度直接显示在小窗里。
- **拖着改期。** 在日历里把待办拖到另一天就改期，拖到底部的未排期区就清除时间；逾期的事一键全部推到明天。
- **把目标拆成步骤。** 新建一个带截止时间和定时步骤的计划——或者在「计划」页顶部输入一句话目标，让计划生成器在后台对话里调研并起草。它只问会改变计划的问题，你确认预览之前不会写入任何内容。
- **让 agent 管理你的清单。** 在任意对话里说「新建一个一周内完成插件发布的计划，每天一步」或「这周完成了多少？」——`plan` 工具（30 个操作）读写的就是同一份列表，面板即时更新。
- **到点就提醒。** 提醒由 DSH 宿主进程调度，窗口关着也会触发：面板里弹出横幅；装了可选的 companion 后，桌面右下角还会弹出带「完成 / 稍后 / 推到明天」按钮的卡片。
- **重复与回顾。** 循环待办（每天 / 每周 / 每 N 天 / 每月）、周一的每周回顾，以及周 / 月 / 年统计。

## 快速开始

1. **安装**：`dsh plugin add dsh-plan-assistant`，或从插件市场安装（见[安装](#安装)）。
2. **打开**：点击左侧栏的**计划**。
3. **添加**：按 `N`，输入一行，回车。按 `?` 查看全部快捷键。面板打开后或点一下面板任意位置，快捷键就能直接用，不必先点某个按钮。
4. **随手记**：在任何应用里按 `Alt+Space`，输入一行，回车。这需要先装好 companion（一次性操作，见[安装](#安装)）。

## 随处呼出：`Alt+Space` 快速捕获

不用切回 DSH：无论正在用哪个应用，按下 `Alt+Space`，鼠标所在的屏幕上会居中弹出一个置顶小窗，输入框已经获得焦点，可以直接打字。

- **记一件待办。** 输入一行，例如 `明天 15:00-16:00 整理 Redis 缓存穿透笔记 p1 #面试`。日期、时间、优先级和标签会解析成一个个 chip，保存前可以逐个删掉；按回车即写入。
- **起草一个计划。** 点一下「计划」，输入一句目标，例如 `两周内准备完年终述职汇报`，回车。计划生成器随即在后台对话里开始工作，小窗实时显示它进行到哪一步（理解 → 调研 → 决策 → 拆解 → 预览 → 写入）；有问题等你回答或草稿就绪时，点「去回答」或「去预览」回到面板。和面板里一样，草稿要经过你预览确认才会写入。

输入框下方是精简版的「今天」：逾期分诊、置顶、四象限或时间轴、已完成的折叠行。小窗、面板和 agent 用的是同一份数据，在这里记下的事会立刻出现在面板里。

小窗失焦时自动收起（点图钉图标可以钉住），按 `Esc` 收起，按住顶栏拖动可以移动，高度随内容变化，并跟随系统的深浅色。快捷键可以在配置里用 `hotkey` 更换；它被其他程序占用时插件不会争抢，换一个组合后重启 DSH 即可。

> `Alt+Space` 快速捕获与提醒卡片由一个约 3 MB 的原生小程序（`dsh-plan-assistant-shell-<平台>`，基于 Tauri 2 与系统自带的 WebView）提供，它作为可选依赖随插件安装，不需要额外步骤；详见[安装](#安装)。

## 安装

```sh
dsh plugin add dsh-plan-assistant
```

或在 dshmarket 的「发现」页搜索「计划助手」/ "plan assistant"。

**启用 `Alt+Space` 快速捕获与桌面通知卡片。** 这两项功能由一个约 3 MB 的原生小程序提供（Tauri 2 + 系统自带的 WebView：Windows 用 WebView2，随 Windows 11 内置、绝大多数 Windows 10 也已预装；macOS 用自带的 WKWebView）。它按平台打成 `dsh-plan-assistant-shell-win32-x64`、`-darwin-arm64`、`-darwin-x64`、`-linux-x64`、`-linux-arm64` 五个包，列在插件的 `optionalDependencies` 里，安装插件时 pnpm 只会带上匹配当前系统的那个——不需要 Node、不需要 `npm install`、也不下载 Electron。装好插件后重启 DSH 即可按 `Alt+Space`。

插件状态里的 `backend` 字段显示实际使用的是哪种后端：`shell` 表示原生壳，`electron` 表示开发机上的回退方案（见 `companion/README.md`）。平台包尚未发布或当前平台没有对应包时，可以用配置项 `companionExecutable` 指向一个自行构建的可执行文件（`cd shell/src-tauri && cargo build --release`，产物在 `target/release/`）；两者都没有时其余功能照常可用，提醒仍以面板横幅显示。

**在 macOS 上使用。** 原生壳同样支持 macOS 10.15 及以上，Apple 芯片和 Intel 各有一个包（`dsh-plan-assistant-shell-darwin-arm64` / `-darwin-x64`），安装插件时自动带上。包里是一个 `dsh-plan-assistant-shell.app`，由 Host 在后台启动：没有 Dock 图标、不出现在 Cmd+Tab 里，也不需要「辅助功能」之类的任何权限。默认快捷键 `Alt+Space` 在 Mac 上就是 `⌥Space`（Option+空格）；如果与输入法或其他软件冲突，在配置里把 `hotkey` 换成别的组合（例如 `CmdOrCtrl+Shift+Space`）。提醒卡片在 Mac 上和 Windows 一样是窗口卡片，不是系统通知。通过 npm / pnpm 安装的包可以直接运行；如果是自己下载或拷贝过来的构建，首次启动可能被 Gatekeeper 拦下（「无法打开，因为无法验证开发者」），在终端执行 `xattr -dr com.apple.quarantine <路径>/dsh-plan-assistant-shell.app` 即可。要在 Mac 上自行构建：装好 Xcode 命令行工具后执行 `cd shell/src-tauri && cargo build --release`，再执行 `node scripts/pack-shell.mjs --platform darwin-arm64 --binary shell/src-tauri/target/release/dsh-plan-assistant-shell`，把生成的 `dist/dsh-plan-assistant-shell-darwin-arm64/` 放进插件的 `node_modules/`，或者用 `PLAN_QUICK_SHELL` 指向其中的可执行文件；验证用 `PLAN_QUICK_SMOKE_PROTOCOL_ONLY=1 node testkit/quick-smoke.mjs`。网页视图的 cookie 由系统 WebKit 保存（`~/Library/WebKit/` 下），与 Windows 的 `%LOCALAPPDATA%\dsh-plan-assistant\companion` 对应。

其他安装方式：

<details>
<summary><strong>插件市场、让 agent 安装、tgz、本地目录</strong></summary>

**从插件市场。** 在 dshmarket 的「发现」页（即 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 精选列表）搜索「计划助手」或 "plan assistant"，点击卡片安装。

**让 agent 安装。** 直接让 agent 安装 `dsh-plan-assistant`，它会通过 `plugin_manager` 的 `install_bundle` 完成。

**从 tgz 或本地目录。** 下载 [GitHub Release](https://github.com/Teletes/dsh-plan-assistant/releases) 附带的 `.tgz`，或执行 `npm pack`，然后以 tgz 路径为目标调用 `plugin_manager` 的 `install_bundle`；本地目录可通过**插件 › 添加插件**安装。

发布不到 24 小时的版本可能还解析不到；请写明版本号，例如 `dsh plugin add dsh-plan-assistant@1.7.0`。

</details>

## 配置

在插件行配置中设置（**插件 › 计划助手**）。常用项与默认值：

| 键 | 默认值 | 含义 |
|---|---|---|
| `hotkey` | `Alt+Space` | 快速捕获窗口的全局快捷键。 |
| `companion` | `true` | 启动 Electron companion（快速捕获与通知卡片）。 |
| `defaultRemindOffsetMin` | `0` | 新建带时间待办的默认提醒提前量；`0` = 到时提醒，`null` = 不默认提醒。 |
| `snoozeMinutes` | `10` | 「推迟 10 分钟」实际推迟的分钟数。 |
| `defaultBlockMinutes` | `60` | 只填开始时间的待办默认的结束时长；`0` 保持为纯时点。 |

<details>
<summary><strong>全部配置项</strong></summary>

| 键 | 默认值 | 含义 |
|---|---|---|
| `hotkey` | `Alt+Space` | 快速捕获窗口的全局快捷键。 |
| `companion` | `true` | 启动 Electron companion（快速捕获与通知卡片）。 |
| `companionExecutable` | — | 自定义的快速捕获程序路径：优先于随插件安装的原生壳；也可用环境变量 `PLAN_QUICK_SHELL` 指定。 |
| `defaultRemindOffsetMin` | `0` | 新建带时间待办的默认提醒提前量；`0` = 到时提醒，`null` = 不默认提醒。 |
| `quietHours` | — | `{ "from": "22:00", "to": "08:00" }`，静默时段内的提醒顺延到时段结束。 |
| `snoozeMinutes` | `10` | 「推迟 10 分钟」实际推迟的分钟数。 |
| `reminderChannel` | `auto` | `window` 强制桌面卡片，`native` 强制系统通知，`auto` 在 Windows / Linux 用卡片、在 macOS 用系统通知。 |
| `language` | `zh` | 通知文案语言，`zh` 或 `en`。 |
| `defaultBlockMinutes` | `60` | 只填开始时间的待办默认的结束时长；`0` 保持为纯时点。 |

</details>

<details>
<summary><strong>键盘快捷键</strong></summary>

面板获得焦点即可使用：打开面板或在面板任意处点一下都会让它获得焦点；点过的那一行同时成为键盘光标所在行，行操作键立刻对它生效。没有在行之间移动光标的按键——想操作哪一行就点哪一行。

| | |
|---|---|
| **导航** | `N` 新建 · `/` 搜索 · `1`–`5` 切换页签 · `V` 时间轴 / 四象限 · `?` 快捷键列表 |
| **操作点选的行** | `Space` 完成 / 重开 · `Enter` 展开 / 收起计划 · `E` 行内编辑 · `P` 循环优先级 · `Shift+P` 置顶 · `Del` 或 `Backspace` 删除 · `Ctrl/Cmd+Z` 撤销刚才的删除 |
| **多选** | `X` 加入多选 · `Esc` 清除选择 / 关闭 |

字母键按物理键位识别，开着 Caps Lock 也不会把 `j` 变成别的快捷键；输入框和打开的对话框保留自己的按键。

</details>

## 数据

全部数据留在本机：一个 JSON 文件 `$DSH_HOME/storages/plan-assistant/plans.json`，由 DSH 宿主写入，所有浏览器与 agent 共用。删除都经过可恢复的回收站（7 天、最多 50 条），完成账本保留三年，旧版本数据在首次加载时自动迁移。插件本身只与本机宿主通信。计划生成器以普通的 agent 对话运行，因此目标内容以及 agent 调研时读取到的资料会发送到你配置的模型服务商。

## 环境要求

- DeepSeek Harness `>= 0.2.2-rc.5`（已在 `0.2.2-rc.5` 上验证）。
- 可选：快速捕获窗口与通知卡片需要 Electron 33 companion（见[安装](#安装)）。

## 开发

仓库根目录即包目录；`npm pack --dry-run` 可查看发布文件清单。

```sh
npm test                            # node --test — 194 项检查
node testkit/stats-render-smoke.mjs # 渲染统计页的各个视图
node testkit/quick-smoke.mjs        # 用真实 companion 与假宿主跑通快速捕获窗口
node testkit/toast-smoke.mjs        # 提醒通知卡片
python testkit/readme-shots.py tour # 从正在运行的 DSH 重新截取 README 截图
node testkit/quick-shot.mjs         # 重新截取快速捕获窗口的两张 README 截图
companion\node_modules\electron\dist\electron.exe testkit\kbd-focus-smoke.cjs   # 在真实浏览器里验证快捷键的焦点机制
```

两个 companion 冒烟测试默认使用 `companion/` 里的 Electron；设置 `PLAN_QUICK_TEST_SHELL=<可执行文件>` 则改为驱动原生壳（例如 `PLAN_QUICK_TEST_SHELL=shell/src-tauri/target/release/dsh-plan-assistant-shell.exe`），经 WebView2 的 DevTools 协议检查同一套页面。键盘焦点冒烟测试和快速捕获截图脚本仍需要 Electron（在 `companion/` 里执行一次 `npm install`）。原生壳的构建、验证与打包见 [shell/README.md](shell/README.md)。

## 许可证

[MIT](LICENSE)
