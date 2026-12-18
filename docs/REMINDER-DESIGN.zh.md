# 计划助手 · 待办到期提醒 — 三个设计方案（逻辑 + UI）

> 状态：已选定并实现方案 B（见文末「实现记录」）。日期：2026-12-17。

## 0. 现状与缺口

插件目前并没有一个"用户可感知"的到期提醒功能，只有两处半成品：

| 位置 | 做了什么 | 为什么不算"到期提醒" |
|---|---|---|
| `client.js:7439-7465` 面板边界轮询 | 每 30 s 扫一遍未完成待办的 `start` / `due`，越过边界的瞬间弹面板内 toast，并在浏览器授权后发一条 Web `Notification` | 只在 **GUI 页面开着且 JS 定时器在跑** 时有效；后台标签页会被浏览器节流；刷新后 `seenBoundariesRef` 丢失，"打开面板时已经过期"的项永远不会提醒；只能"到点提醒"，没有"提前 N 分钟"；没有稍后/完成动作 |
| `client.js:8948-8955` "开启到期提醒" 按钮 | 只做一件事：向浏览器申请 `Notification` 权限 | 权限是按源（origin）授予的，关掉 GUI 后什么都不会发生 |
| `tool.js:889-954` agent 工具 `remind` | 当 **agent** 调用 `plan remind` 时，通过 Host `schedule` 服务建一条定时任务，到点在**发起对话**里跑一轮提示词 | 用户在面板上看不到、改不了、取消不了；提醒落在聊天里而不是系统通知；每次提醒消耗一次模型调用 |

Host 侧（通过 `cordis_inspect` 核实）**没有**系统通知 / 托盘服务；可用的投递通道只有四条：

1. 面板浏览器 `Notification`（现状）。
2. **Electron 伴生进程** `companion/main.js` — 已有 Host→伴生进程的命名管道 ndjson 控制通道（`quick-host.js:334-338` 的 `send()`），主进程可以直接 `new Notification()` 发 **Windows 原生 toast**，GUI 窗口关着也能发；点击后已有 `shell.openExternal('dsh://open')` 拉起主窗口的路径（`main.js:162-165`）。
3. Host `schedule` 服务（`create / list / edit / run`）— 投递方式是"在某个 Session 里跑一轮 agent"。
4. `/api/plan-assistant/events` SSE 修订流（`routes.js:307-359`）— Host 任何写操作都会即时推到面板。

## 1. 调研结论（影响设计的部分）

- **提醒模型**（[Todoist 帮助中心](https://www.todoist.com/help/todoist/features/introduction-to-reminders-9PezfU)）：① "自动提醒"——只要任务带日期+时间就默认提醒，提前量在设置里统一配置（或关闭）；② "自定义提醒"——可以是绝对时间，也可以是"到期前 N 分钟"，一个任务可挂多个；③ "延后（snooze）"**只在移动端**提供，网页/桌面端 deliberately 不做。
- **提醒弹窗的动作**（[TickTick 帮助](https://help.ticktick.com/articles/7055782395743567872)）：提醒弹窗提供「忽略 / 开始专注 / 完成 / 延后」四个动作，并强调"在应用外和锁屏时也能收到"。
- **Electron 原生通知能力**（[Electron Notification 文档](https://www.electronjs.org/docs/latest/api/notification)）：Windows 现已支持 `actions`（`button` / `selection`）、`Notification.handleActivation`（点击/按钮统一回调，含冷启动）、`id` + `groupId`（对应 toast 的 Tag/Group，可用于 **撤回**已发通知）、`timeoutType: 'never'`（常驻操作中心）、`urgency`、`toastXml`（完全自定义）。2022 年"Windows 不支持通知动作按钮"的 issue（[electron/electron#36069](https://github.com/electron/electron/issues/36069)）已随新 API 关闭。
- **Windows toast 的工程注意点**（[Proper Windows Notifications on Electron](https://dev.to/randomengy/proper-windows-notifications-on-electron-38jo)）：需要稳定的 AUMID（`app.setAppUserModelId`）才能正确显示应用名/图标；用 tag/group 可以撤回过期通知（"完成待办后自动清掉旧 toast"）；通知激活时窗口不一定能抢到前台焦点，可用 `dsh://open` 协议激活替代。

---

## 2. 方案 A — 面板内提醒（纯前端增强）

**一句话**：不碰 Host，把现有的边界轮询升级成"可提前、可稍后、可完成"的面板内提醒。

### 逻辑
- **数据**：待办新增可选字段 `remind: { offsetMin: number }`（相对 `due`，无 `due` 时相对 `start`）。存储层只需在 `sanitizeTodo` 放行该字段（`store.js:217-247`），schema 升到 v10，旧文件无感读取。
- **调度**：面板维护"下一个提醒时刻" = min(所有未完成待办的 `trigger − offsetMin`)，用 **一个精确的 `setTimeout`** 对准它（而不是 30 s 轮询）；到点后重新计算下一个。触发时刻 = `trigger − offsetMin`；`offsetMin = 0` 即"到时提醒"。
- **去重与恢复**：已触发记录写入 `localStorage`（`todoId + trigger` → fired），刷新后不重发；打开面板时已过期的提醒**首次会补发一条**（修复现状"打开时不提醒"的缺口），之后不再重复。
- **动作**：toast 上提供「完成」「稍后 10 分钟」「推迟到明天」；"稍后"把下一次触发推到 `now + 10min`，不改动待办本身；"推迟到明天"复用现有 `postpone` 路由。
- **投递**：面板内 toast + 浏览器 `Notification`（若已授权）；点击通知 → `window.focus()`。

### UI
- `DateEditor`（`client.js:2357-2404`）在循环规则下方增加一行「提醒」：`[到时] [提前10分钟] [提前30分钟] [提前1小时] [提前1天] [不提醒]` 的分段按钮。
- 行内到期时间 chip（`client.js:7775-7791`）右侧出现一个小 🔔 图标：实心=已设提醒、半透明=本轮已提醒过。
- 面板标题处的「开启到期提醒」按钮保留，但只在"存在设了提醒且未授权"时出现。
- toast 升级为带动作条的横幅：标题「到期了：{title}」，副标题「计划 · #计划名」，右侧三个文字按钮。

### 改动范围
`store.js`（字段）、`client.js`（DateEditor / 行 / watcher / toast）、`tool.js` 与 `routes.js` 的 `edit` 透传 `remind`、locale。

### 取舍
✅ 零新依赖、改动最小、当天可做。 ❌ GUI 必须开着；后台标签页定时器会被节流到分钟级；没有原生 toast；Host 重启/页面关闭期间全部丢失。

---

## 2. 方案 B — 宿主调度 + Electron 原生通知（推荐）

**一句话**：把"什么时候该提醒"搬到 Host 进程里算，由 Electron 伴生进程发 **Windows 原生 toast**，面板只是众多展示面之一。

### 逻辑
- **数据**（schema v10）：
  ```js
  // todo
  remind?: { offsetMin: number }   // 相对 due（无 due 则相对 start）；缺省 = 不提醒
  remindedAt?: number              // 本轮最后一次触发时间；循环任务的后继轮不带此字段，自然重新提醒
  snoozeUntil?: number              // "稍后"后的下一次触发时刻
  ```
  新增插件配置：`defaultRemindOffsetMin`（新建带时间的待办时默认提前量，`null` = 不默认提醒）、`quietHours?: { from, to }`（静默时段内的提醒顺延到 `to`，面板横幅照常显示）。
- **调度器**（新模块 `reminders.js`，纯函数 + 一个可注入的 timer，便于单测）：
  1. 订阅 `store.subscribe`（每次修订都会回调，和 SSE 同源）→ 重算全部未完成待办的"下一次触发时刻"。
  2. 只持有 **一个** `setTimeout`（`unref()`，和 `routes.js:344` 的 keepalive 同一约定，不拖住测试进程），对准最早的那个；到点后触发并重算。
  3. 触发时：写入 `remindedAt`（持久化，Host 重启不会重发）→ 这一步本身就会经 SSE 推到面板；再调用 `deps.companionSend({ type: 'notify', id, title, body, actions: [...] })`。
  4. 伴生进程回传 `{ type: 'notify-click', id }` / `{ type: 'notify-action', id, actionIndex }` → Host 直接改 store（完成 / 稍后 / 推迟）→ 面板经 SSE 同步。
  5. 待办被完成、删除、改期时，若已发过 toast，发 `{ type: 'notify-close', id }` 让伴生进程用同一个 `Notification.id` 调 `close()` 撤回旧通知。
  6. **离线补偿**：Host 启动时，若存在 `trigger < now` 且 `remindedAt` 缺失的待办，合并成一条「离开期间有 N 项到期」的 toast，并标记 `remindedAt`，避免逐条轰炸。
- **投递链（逐级降级）**：伴生进程 `phase === 'ready'` → 原生 toast；否则若有 SSE 订阅者（面板开着）→ 面板横幅 + 浏览器 `Notification`；都没有 → 只记录 `remindedAt`，面板下次打开时显示"错过"横幅。
- **伴生进程侧**（`companion/main.js` 的 `handle()`，`main.js:168-205`）新增 `notify` / `notify-close` 两个消息类型；启动时 `app.setAppUserModelId('ai.deepseek.dsh.plan-assistant')`；通知带 `groupId: 'plan-assistant'`、稳定 `id = todoId + ':' + round`、`actions: [{type:'button', text:'完成'}, {type:'button', text:'稍后 10 分钟'}]`，`timeoutType: 'never'`（留在操作中心直到被处理或撤回）；`click` → `openPanel()`。
- **agent 工具 `remind`**：改为写 store 的 `remind` 字段（与面板同一数据），而不再另起一条 Host `schedule` 任务；描述里说明"提醒会以系统通知形式发出"。

### UI
- **设置提醒**：`DateEditor` 新增「提醒」分段控件（同方案 A），并在保存时一并写入。
- **行内标识**：到期时间 chip 旁的 🔔（实心/半透明），hover 提示「提前 30 分钟提醒 · 14:30」。
- **标题区**：「开启到期提醒」按钮替换为 **🔔 图标 + 今日待提醒数**（如 `🔔 3`），点开是一个小面板：列出接下来 24 h 的提醒时刻，每行可快速「关闭提醒」。
- **原生 toast 样式**：标题「到期了：周报整理」/「开始了：设计评审」；正文「计划：Q4 复盘 · 15:00 到期 · 提前 30 分钟」；按钮「完成」「稍后 10 分钟」；点击正文 → 拉起 DSH 主窗口并定位到该待办（`dsh://open` 已有）。
- **面板横幅**（SSE 驱动，与 toast 同步出现）：顶部滑入，6 s 自动收起，但 🔔 计数常驻；"稍后"后横幅显示「将于 14:40 再次提醒」。
- **设置**：插件 Config 中新增 `defaultRemindOffsetMin`、`quietHours`、`notifyWhenDone: false`（完成后是否保留 toast）。

### 改动范围
`store.js`（v10 字段）、新增 `reminders.js`、`index.js`（捕获 `mountQuickCompanion` 返回的 `send`，挂调度器）、`quick-host.js`（转发 `notify-*` 事件到状态机）、`companion/main.js`（两个消息类型 + AUMID）、`routes.js`（`edit` 透传 + `remind` 路由）、`client.js`（DateEditor / 行 / 标题区 / 横幅）、`tool.js`、locale、测试（`reminders.test.js`、`quick-host.test.js` 扩展）。

### 取舍
✅ GUI 关着也能提醒（只要 Host + 伴生进程在跑）；原生 toast 带动作按钮，可从通知栏直接完成；过期通知可撤回；Host 重启不重发、离线有补偿；面板、agent、快速记录窗口共享同一份提醒设置。 ❌ 需要伴生进程已安装（未安装时自动降级为方案 A 的浏览器通知）；改动面最大（约 6 个文件）。

---

## 2. 方案 C — 提醒即 DSH 日程任务（由助手在对话里播报）

**一句话**：每条提醒都是一条真正的 Host `schedule` 任务，由 DSH 的调度器在某个对话里跑一轮提示词来"播报"，面板只负责创建和管理这些任务。

### 逻辑
- **数据**：待办新增 `remind: { offsetMin }` 与 `scheduleId?: string`（Host 任务的 id）。
- **同步规则**：设置/修改提醒 → `schedule.create` 或 `schedule.edit`；取消提醒、完成、删除 → `schedule.edit` 置为停用或删除；待办改期 → 同步改任务的 `timing.at`。任务 `target` 默认"创建该待办的对话"（面板创建的则 `new_once`，开一个专门的「计划提醒」对话，避免散落）。
- **播报内容**：提示词模板「这是计划助手的自动提醒：待办《X》将于 15:00 到期，属于计划《Y》。若已完成请简短确认；否则用一句话提醒，并询问是否需要推迟。」——助手可以**结合上下文**（比如顺手把相关材料准备好，或直接调用 `plan postpone`）。
- **附加能力**：用 `schedule` 的 RRULE 再建一条「每个工作日 08:00 播报今日 agenda」的任务，把提醒升级为每日简报。
- **离线与持久**：完全交给 DSH 调度器（`schedule/changed` 事件表明任务集是持久化的），Host 重启后仍在。

### UI
- `DateEditor` 中「提醒」行的选项改为两种投递方式：`[系统通知]`（走方案 B）/ `[在对话中提醒]`（本方案）。
- 行内标识用 💬 而非 🔔，hover 显示「将于 14:30 在对话中提醒」。
- 标题区新增「今日提醒」折叠条：通过新增路由 `GET /api/plan-assistant/reminders`（内部调 `schedule.list()`）读取 Host 任务，列出今天将触发的提醒，每行带「打开对话」。
- agent 工具的 `remind` 成为面板和 agent 共用的入口（面板按钮 ↔ agent 调用 ↔ 同一 store 方法）。

### 改动范围
`store.js`（字段）、`tool.js`（remind 改为 store 方法 + 同步 schedule）、`routes.js`（新路由 + 透传）、`client.js`（DateEditor / 今日提醒条 / 💬 标识）、locale、测试。

### 取舍
✅ 零通知管道改动，复用 DSH 持久调度器；提醒带上下文、可执行动作；GUI/Host 重启都不丢。 ❌ 每次提醒 = 一次模型调用（有成本、有秒级延迟、依赖模型可用）；提醒落在聊天里而非系统通知，不够"打断"；无法从通知栏直接完成待办；提醒分散在插件 store 和 Host 任务两处，需维护一致性。

---

## 3. 对比

| 维度 | A 面板内提醒 | B 宿主调度 + 原生通知 | C 对话播报 |
|---|---|---|---|
| GUI 关闭后仍能提醒 | ✗ | ✓（Host + 伴生进程在跑即可） | ✓ |
| 投递形式 | 面板 toast + 浏览器通知 | **Windows 原生 toast** + 面板横幅 + 浏览器通知降级 | 对话消息 |
| 从通知直接完成 / 稍后 | 面板内可以 | ✓（toast 按钮） | ✗（需在对话里回复） |
| 提前 N 分钟 | ✓ | ✓ | ✓ |
| 错过提醒的补偿 | 刷新后补发一次 | 启动时合并播报 | 由调度器补投 |
| 过期通知撤回 | ✗ | ✓（tag/group） | ✗ |
| 模型调用成本 | 无 | 无 | 每次提醒一次 |
| 新增依赖 | 无 | 无（复用已有伴生进程） | 无 |
| 改动面 | 小（2 文件） | 大（≈6 文件 + 伴生进程协议） | 中（4 文件） |
| 提醒延迟 | 秒级（受后台节流影响） | 秒级 | 秒~十秒级（模型响应） |

## 4. 推荐

**以 B 为主干，C 作为可选的"增强播报"开关。** 理由：到期提醒的本质是"在用户没盯着面板时把他拉回来"，这只有在 Host 侧调度 + 原生通知下才成立；而 C 的"助手结合上下文播报"对重要事项很有价值，适合作为 B 之上针对单条待办的 opt-in（例如仅 q1 事项开启），而不是默认投递方式。A 的精确 `setTimeout`、持久化已触发状态等改进会被 B 的调度器自然吸收。

### 建议的实现顺序（选定 B 后）
1. `store.js` v10：`remind / remindedAt / snoozeUntil` 字段 + `setReminder()`；`routes.js` / `tool.js` 透传。
2. `reminders.js` 纯函数：`nextTrigger(todos, now)`、`shouldFire(todo, now)`、`missedDigest(todos, now)`，配单测。
3. 伴生进程协议：`notify / notify-close` 下行，`notify-click / notify-action` 上行；`quick-host.test.js` 用假 socket 覆盖。
4. 面板 UI：DateEditor 提醒行、行内 🔔、标题区 🔔 计数与 24 h 列表、SSE 横幅；移除旧的 30 s 轮询。
5. 可选：C 的「在对话中提醒」开关 + 每日 agenda 任务。

---

## 5. 实现记录（方案 B，2026-12-17）

按上面的顺序落地，与设计的差别和实现中确认的事实：

- **数据**：`store.js` 升到 schema v10；`remind: { offsetMin }`、`remindedAt`、`snoozeUntil` 落在待办上。循环任务的后继轮继承规则但不继承调度戳（自然重新提醒）。改期（`edit` / `reschedule` / `postpone`）清掉戳，提醒重新武装；完成时清掉 `snoozeUntil`。默认提醒通过 `createStore(file, legacy, { defaultRemindOffsetMin })` 注入（`index.js` 默认 `0`，即到时提醒；配置 `null` 关闭），只作用于**新建**的带时间待办，旧数据不受影响。
- **创建时已过点不触发**：新建待办若触发时刻已过去（导入的逾期项、补录的早前时间），`remindedAt` 在创建时即打上，避免一录入就弹提醒。
- **提醒锚点按待办形态选择（schema v11，第二天的修正）**：第一版把提醒一律锚在 `due`（无 due 才退回 `start`），于是生成器排出的时间块只在**结束**时提醒，开始时没有动静——对时间块来说这是错的时点。现在规则是 `{ offsetMin, at? }`：`at` 省略时按待办选择——有开始时间就在**开始时**提醒（像日历事件），只有截止时间就在到期时；同时有两个时间的待办在编辑器里可选「开始时 / 到期时 / 开始和到期」。调度戳改为按锚点记账 `reminded: { start?, due? }`，"稍后"记住房的是哪个时点（`snoozeKind`），v10 的 `remindedAt` 加载时迁移为对应锚点的戳。通知文案区分「开始时间到了 / 即将开始」与「到期了 / 即将到期」，合并通知按构成命名。
- **调度器** `reminders.js`：纯函数 `remindTrigger / nextReminderAt / dueReminders / earliestReminder / buildNotification / quietDelay` + `createReminderDispatcher`（可注入时钟与定时器，单测 16 项）。一次 tick 内到点的待办合并为一条通知；"稍后"后再触发时文案带「已稍后提醒」前缀；待办在别处完成后自动 `notify-close` 撤回通知。
- **伴生进程**（Electron 33.4.11）：新增 `notify` / `notify-close` 下行命令与 `notify-capability / shown / click / action / closed / failed` 上行事件。核实该版本类型定义后确认：`Notification.actions` **仅 macOS 支持**，Windows 上的系统通知没有按钮。
- **通知卡片改为伴生进程自己的窗口**（`companion/toast.js` + `toast.html` + `toast-preload.js`）：右下角无边框、透明、置顶、不抢焦点（`showInactive`）的小窗口，带「完成 / 推迟 10 分钟 / 推迟到明天」三个按钮，点击卡片拉起 DSH，45 秒无操作自动收起，最多叠放三张。Windows / Linux 默认走卡片；macOS 默认走系统通知（那里按钮可用）；`reminderChannel: window | native | auto` 可强制。原来"Windows 原生通知"的方案在本机被系统通知开关挡住（见下），而且即便开关打开也没有按钮，所以不再作为默认。
- **两处语义修正（用户反馈）**：① 智能输入里的单个时间原先落在截止时间，于是"晚上7点半提醒我吃饭"生成的是 19:30 截止、开始为空。现在单个时间是**时点**，填入开始时间（提醒随之在开始时触发）；带"前 / 之前 / 截止 / by"的才是截止时间，循环任务的单个时间仍作为排期锚点落在截止时间。② 卡片/横幅的"稍后 10 分钟"原先只重设提醒、不动待办时间，用户看不到变化；现在改为「推迟 10 分钟」——待办的开始与结束一起后移，提醒在新时间再次触发（store 的 `shiftMinutes`）。仅重设提醒、不动时间的语义保留为 API 级的 `snooze` 路由。
- **开始型待办默认 1 小时块**（用户提议，评估后采纳）：只填开始、不填结束的待办，在 store 写入层（`cleanTodoFields` / `updateTodo`）补 `due = start + defaultBlockMinutes`（默认 60，`0` 关闭），面板、快速记录窗口、agent 工具、生成器四条路径共用这一处规则；显式给出的结束时间永远优先，加载旧数据时不改写。效果："晚上7点半提醒我吃饭"是 19:30–20:30 的块，提醒在 19:30 触发，「推迟 10 分钟」开始与结束一起后移到 19:40–20:40。循环任务的单个时间仍落在截止时间（排期锚点不能随之偏移）。
- **本机诊断**（`testkit/toast-probe.cjs`）：这台机器 Windows 全局通知处于关闭状态（`HKCU\…\PushNotifications\ToastEnabled = 0`），每个变体都以 `WPN_E_NOTIFICATION_TYPE_DISABLED (0x803E0114)` 失败；而 `Notification.isSupported()` 在这种情况下仍返回 `true`，所以不能靠它判断能否投递。通知卡片与系统开关无关，`testkit/toast-smoke.mjs` 用真实伴生进程跑通了"能力上报 → 显示 → 渲染三个按钮 → 点按钮回报 action → `notify-close` 撤回"（10 项）。方案中"设置 AUMID / 开始菜单快捷方式"一步**不做**（探针证明失败与 AUMID 无关；需要系统通知时 Electron 文档建议在开始菜单固定 electron.exe，README 里有说明）。
- **面板**：`DateEditor` 新增「提醒」分段行；行内到期 chip 旁 🔔；标题区「开启到期提醒」按钮换成 🔔 + 24 小时提醒数，弹层列出每条的触发时间（点击打开其时间编辑器）与通知通道状态；横幅由 SSE 修订驱动（`remindedAt` 刚增长且在一分钟内），带「完成 / 稍后 10 分钟 / 推迟到明天」；旧的 30 秒轮询已移除。浏览器通知只在伴生进程不投递时作为兜底，权限申请收进弹层。
- **agent 工具**：`remind` 不再调用 Host `schedule`，改为写 store 规则（计划 id → 全部未完成步骤），`clear: true` 清除；`add` / `items[]` / `edit` 接受 `remind: { offsetMin }`；输出行带 `reminder …`。`schedule` 桥保留在 `index.js`，供日后可选项 C 使用。
- **测试**：164 项通过（新增 `reminders.test.js` 20 项，`store / host / quick-host / client` 各有扩展；面板与宿主的提醒算法逐例对照），另有两个用真实 Electron 伴生进程的冒烟/诊断脚本（`testkit/toast-smoke.mjs`、`testkit/toast-probe.cjs`）。`test/store.test.js` 里 `a blocked until stays unspawned…` 一项依赖墙钟时间，在改动前就偶发失败，未改动。
