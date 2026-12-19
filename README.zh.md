# dsh-plan-assistant · 计划助手

DeepSeek Harness 侧栏里的计划助手：今天的时间轴 / 四象限议程、可拖拽改期的月历、带步骤的多天计划、循环任务、完成统计、到期提醒，以及一个与面板共享同一份数据的 `plan` agent 工具。

[English](README.md) · [完整功能说明](docs/DETAIL.zh.md)

![左侧栏入口与计划面板](docs/preview.svg)

## 功能

- **今天** — 周条、时间轴或 2×2 四象限布局、置顶组、带「→ 明天」的逾期分诊卡、已完成折叠。
- **日历** — 月视图；把待办拖到另一天即改期（保留钟点），拖到底部未排期区即清除时间。
- **计划** — 带截止时间与定时步骤的多天目标；拥有步骤的计划由步骤决定完成状态。
- **全部** — 按天分组的完整列表，带搜索、筛选、markdown/JSON 导入、可恢复的回收站、ICS/JSON 导出。
- **统计** — 基于只增不删的完成账本的周 / 月 / 年统计：完成数、计划时长、完成率与准时率、连续天数、趋势、分布、计划健康度与至多三条洞察；周一自动打开每周回顾。
- **计划生成器** — 输入一句话目标，后台对话中的 agent 调研并起草整份计划，只问会改变计划的问题，预览确认后才写入。
- **循环待办** — 每天 / 每周指定日 / 每 N 天 / 每月，固定日程滚动；可跳过某一期而不终止系列。
- **到期提醒** — 由宿主进程调度，窗口关闭也能触发；面板横幅提醒，配合可选的 companion 以桌面通知卡片呈现，带完成 / 稍后 / 推到明天按钮。
- **快速捕获** — 可选的 `Alt+Space` 置顶小窗（Electron companion），同样的智能输入，并实时显示正在进行的计划生成。
- **`plan` agent 工具** — 29 个操作共享同一份数据：增删改、批量步骤、循环、提醒、统计、回收站，以及生成器的 `gen_*` 协议；agent 的每处改动即时推送到已打开的面板。
- **智能输入** — 一行解析日期、时间段、循环规则、优先级（`p1`–`p4`，或「重要 / 紧急」关键词）、`#标签`、所属计划与内容。

## 环境要求

- DeepSeek Harness `>= 0.2.2-rc.5`（已在 `0.2.2-rc.5` 上验证）
- Node.js `>= 22`
- 可选：快速捕获窗口与桌面通知卡片需要 Electron —— 在已安装包的 `companion/` 目录里执行一次 `npm install`（约 270 MB）

## 安装

**从插件市场。** 在 dshmarket 的「发现」页或收录了 `dsh-plan-assistant` 的 DSH Discover 索引中搜索「计划助手」或 "plan assistant"，点击安装。

**让 agent 安装。** 直接让 agent 安装 `dsh-plan-assistant`，它会通过 `plugin_manager` 的 `install_bundle` 完成。

**从 tgz 或本地目录。** 下载 [GitHub Release](https://github.com/Teletes/dsh-plan-assistant/releases) 附带的 `.tgz`，或执行 `npm pack dsh-plan-assistant`，然后以 tgz 路径为目标调用 `plugin_manager` 的 `install_bundle`；本地目录可通过侧栏 **插件 › 添加插件** 安装。

安装后从左侧栏的「计划」入口打开。快捷键、提醒偏移、安静时段与通知渠道在插件行配置中设置，全部配置项见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。

## 数据

全部数据留在本机：一个 JSON 文件 `$DSH_HOME/storages/plan-assistant/plans.json`，由 DSH 宿主持久化，所有浏览器与 agent 共用。删除都经过可恢复的回收站；旧版本数据在首次加载时自动迁移。

## 开发

```sh
npm test        # node --test — 188 项检查
```

仓库根目录即包目录；`npm pack --dry-run` 可查看发布文件清单。

## 许可证

[MIT](LICENSE)
