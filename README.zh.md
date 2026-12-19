# dsh-plan-assistant · 计划助手

[![npm](https://img.shields.io/npm/v/dsh-plan-assistant)](https://www.npmjs.com/package/dsh-plan-assistant)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-%E2%89%A5%200.2.2--rc.5-4176e6)](https://github.com/deepseek-ai/deepseek-harness)

DeepSeek Harness 侧栏里的计划助手：一个**计划**面板，包含今天的议程、可拖拽改期的日历、多天计划、循环任务、统计与提醒；同时提供 `plan` agent 工具，agent 读写的就是你看到的同一份列表。输入一句话目标，agent 会替你起草整份计划——预览确认之前不会写入任何内容。

[English](README.md) · [完整功能说明](docs/DETAIL.zh.md) · [更新日志](CHANGELOG.md)

![左侧栏入口与计划面板](docs/preview.svg)

## 亮点

面板有五个页签——**今天**、**日历**、**计划**、**全部**、**统计**；可选的快速记录悬浮窗与 `plan` agent 工具共享同一份数据，一处改动即时同步到其他各处。

- **今天** — 周条与时间轴 / 2×2 四象限双布局（一键或按 `V` 切换）、置顶组、带「→ 明天」的逾期分诊卡、已完成折叠。
- **日历** — 月视图；把待办拖到另一天即改期（保留钟点），拖到底部未排期区即清除时间。
- **计划** — 带截止时间与定时步骤的多天目标；拥有步骤的计划由步骤决定完成状态。
- **计划生成器** — 输入一句话目标，后台对话中的 agent 调研并起草计划，只问会改变计划的问题；你确认预览后，面板才一次写入计划与带时间的步骤。
- **循环待办** — 每天 / 每周指定日 / 每 N 天 / 每月，固定日程滚动；可跳过某一期而不终止系列。
- **到期提醒** — 由 DSH 宿主进程调度，窗口关闭也能触发：面板横幅提醒，配合可选的 companion 以桌面通知卡片呈现，带完成 / 稍后 / 推到明天按钮。
- **统计** — 基于只增不删的完成账本的周 / 月 / 年统计：完成数、计划时长、完成率与准时率、连续天数、趋势、分布、计划健康度、至多三条洞察，以及周一的每周回顾。
- **智能输入** — 一行解析日期、时间段、循环规则、优先级（`p1`–`p4`）、`#标签`、所属计划与内容。
- **`plan` agent 工具** — 30 个操作共享同一份数据：增删改、批量步骤、循环、提醒、统计、回收站，以及生成器的 `gen_*` 协议；agent 的每处改动通过推送即时出现在已打开的面板。
- **快速捕获** — 可选的 `Alt+Space` 置顶小窗，同样的智能输入，并实时显示正在进行的计划生成。
- **导入与导出** — 带实时预览的 markdown / JSON 导入、ICS / JSON 导出，以及可恢复的回收站。

## 快速开始

1. [安装](#安装)插件，然后从左侧栏打开**计划**。
2. 按 `N`，输入一行，回车：

   ```text
   明天 15:00-16:00 整理 Redis 缓存穿透笔记 p1 #面试 备注：带上网上的那篇文章
   12/26 15:00-16:00 Sort Redis cache notes p1 #interview note: bring the article
   ```

   两行都会变成当天 15:00–16:00 的时间块，归入 q1 象限、带上标签，`备注：` / `note:` 之后的文字作为内容。日期与循环关键词是中文（`明天`、`每周三`、`重要且紧急`）；数字日期、时刻、`p1`–`p4`、`#标签` 与 `note:` 则不限语言。每个解析出的字段都以 chip 显示，保存前可以逐项修正。

3. 在任意对话里直接让 agent 操作——它通过 `plan` 工具使用同一份列表：

   > 新建一个计划「一周内完成插件开发并上线插件市场」，截止一周后，每天一个步骤。
   > 这周完成了多少？我的计划排得准吗？

   或者在**计划**页顶部输入一句话目标，让计划生成器和你一起调研、起草。

[完整功能说明](docs/DETAIL.zh.md)描述了每个页签、30 个工具操作与各项边界。

## 安装

**从插件市场。** 在 dshmarket 的「发现」页（即 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 精选列表）搜索「计划助手」或 "plan assistant"，点击卡片安装。

**从命令行。**

```sh
dsh plugin add dsh-plan-assistant
```

**让 agent 安装。** 直接让 agent 安装 `dsh-plan-assistant`，它会通过 `plugin_manager` 的 `install_bundle` 完成。

**从 tgz 或本地目录。** 下载 [GitHub Release](https://github.com/Teletes/dsh-plan-assistant/releases) 附带的 `.tgz`，或执行 `npm pack`，然后以 tgz 路径为目标调用 `plugin_manager` 的 `install_bundle`；本地目录可通过**插件 › 添加插件**安装。

发布不到 24 小时的版本可能还解析不到；请写明版本号，例如 `dsh plugin add dsh-plan-assistant@1.5.0`。

安装后从左侧栏的**计划**入口打开。

### 可选：快速捕获与桌面通知卡片

悬浮窗与通知卡片需要 Electron companion。在已安装包的 `companion/` 目录里执行一次（会下载 Electron，约 270 MB），然后重启 DSH：

```sh
npm install
```

不安装 companion 时其余功能照常可用，提醒仍以面板横幅显示。

## 配置

在插件行配置中设置（**插件 › 计划助手**）。

| 键 | 默认值 | 含义 |
|---|---|---|
| `hotkey` | `Alt+Space` | 快速捕获窗口的全局快捷键。 |
| `companion` | `true` | 启动 Electron companion（快速捕获与通知卡片）。 |
| `companionExecutable` | — | 自定义 Electron 可执行文件的路径。 |
| `defaultRemindOffsetMin` | `0` | 新建带时间待办的默认提醒提前量；`0` = 到时提醒，`null` = 不默认提醒。 |
| `quietHours` | — | `{ "from": "22:00", "to": "08:00" }`，静默时段内的提醒顺延到时段结束。 |
| `snoozeMinutes` | `10` | 「推迟 10 分钟」实际推迟的分钟数。 |
| `reminderChannel` | `auto` | `window` 强制桌面卡片，`native` 强制系统通知，`auto` 在 Windows / Linux 用卡片、在 macOS 用系统通知。 |
| `language` | `zh` | 通知文案语言，`zh` 或 `en`。 |
| `defaultBlockMinutes` | `60` | 只填开始时间的待办默认的结束时长；`0` 保持为纯时点。 |

## 键盘快捷键

`N` 新建 · `/` 搜索 · `1`–`5` 切换页签 · `V` 时间轴 / 四象限 · `↑` `↓`（或 `j` `k`）移动焦点 · `Space` 完成 / 重开 · `E` 行内编辑 · `P` 循环优先级 · `Shift+P` 置顶 · `X` 加入多选 · `A` 全选当前视图 · `Del` 删除（可撤销）· `Esc` 清除或关闭 · `?` 完整列表

## 数据

全部数据留在本机：一个 JSON 文件 `$DSH_HOME/storages/plan-assistant/plans.json`，由 DSH 宿主写入，所有浏览器与 agent 共用。删除都经过可恢复的回收站（7 天、最多 50 条），完成账本保留三年，旧版本数据在首次加载时自动迁移。插件本身只与本机宿主通信。计划生成器以普通的 agent 对话运行，因此目标内容以及 agent 调研时读取到的资料会发送到你配置的模型服务商。

## 环境要求

- DeepSeek Harness `>= 0.2.2-rc.5`（已在 `0.2.2-rc.5` 上验证）。
- 可选：快速捕获窗口与通知卡片需要 Electron 33 companion（见[安装](#安装)）。

## 开发

仓库根目录即包目录；`npm pack --dry-run` 可查看发布文件清单。

```sh
npm test                            # node --test — 188 项检查
node testkit/stats-render-smoke.mjs # 渲染统计页的各个视图
node testkit/quick-smoke.mjs        # 用真实 companion 与假宿主跑通快速捕获窗口
node testkit/toast-smoke.mjs        # 提醒通知卡片
```

两个 companion 冒烟测试需要 `companion/` 里的 Electron（即上面的 `npm install`）。

## 许可证

[MIT](LICENSE)
