# 原生壳设计：用 Tauri 2 替换 Electron companion

> 状态：v1 已实现（插件 1.7.0）。目标：让 `Alt+Space` 快速记录与提醒卡片在**安装插件时即可用**——
> 不再要求用户在 `companion/` 里执行 `npm install`，也不再下载 270 MB 的 Electron。
>
> 实测（Windows x64，Tauri 2.13.1，Rust 1.98）：`dsh-plan-assistant-shell.exe` **3.19 MB**，仅依赖系统 DLL；
> `quick-smoke` 33/33、`toast-smoke` 10/10 在原生壳上通过；`node --test` 194/194。
> 实现过程中修掉的一个坑：`set_size` 设置的是客户区尺寸，而 Windows 上无边框可缩放窗口仍带透明的
> 阴影/缩放边距，用 `outer_size()` 回喂会让窗口每次定高时变宽 22 px——必须用 `inner_size()`。

## 1. 为什么换壳

| | Electron companion（现状） | Tauri 2 原生壳（本设计） |
|---|---|---|
| 体积 | 运行时 268 MB（`electron.exe` 单文件 180 MB），插件包只带 44 KB 源码 | 单个 exe 约 5–8 MB，随插件按平台分发 |
| 获取方式 | 用户手动 `npm install`，默认源 GitHub Releases 在国内超时 | 安装插件时由 pnpm 按 `os`/`cpu` 自动带上匹配的平台包 |
| 前置条件 | Node ≥ 22、npm | 无 |
| 启动 | 约 1–2 s（Chromium 冷启动） | 约 0.3–0.5 s（系统 WebView） |
| 渲染引擎 | 自带 Chromium | 系统自带：Windows WebView2（Win11 内置，Win10 绝大多数预装）、macOS WKWebView、Linux webkit2gtk |

生态先例：`dsh-mobile-plugin` 以 `optionalDependencies` 分发 `dsh-mobile-shell-<平台>`（Tauri 2 + wry，4.5 MB），用 `require.resolve` 定位后 `spawn`。

## 2. 不变的部分（刻意保留）

- **Host ↔ 壳的线协议**一字不改：Host 在命名管道（Windows）/ Unix socket 上监听，发 ndjson 命令
  `auth {url,page}` / `hotkey {accelerator}` / `show` / `hide` / `toggle` / `open-panel` / `quit` /
  `notify {…}` / `notify-close {id}`；壳在 stdout 上回 ndjson 事件
  `ready` / `hotkey-taken` / `shown` / `hidden` / `log` / `page` / `notify-capability` / `notify-shown` /
  `notify-click` / `notify-action` / `notify-closed` / `notify-failed`。
  因此 [quick-host.js](../quick-host.js) 的通道、状态机与 `/plan-assistant/quick/status` 路由全部沿用。
- **启动环境**：`PLAN_QUICK_CHANNEL`（通道端点）、`PLAN_QUICK_HOTKEY`（默认 `Alt+Space`）。
- **页面**：快速记录页仍由 Host 从同源提供（`/plan-assistant/quick`），提醒卡片仍是壳自带的本地静态页。
- **鉴权**：先导航到 Host 的 auth URL（带启动令牌）换得签名 Cookie，再加载快速记录页——WebView2 的
  Cookie 罐随用户数据目录持久化，流程与 Electron 相同。
- **降级**：壳不可用时 Host 退回 Electron（开发机）或报告 `missing`，其它功能不受影响。

## 3. 架构

```
DSH Host（Node，quick-host.js）
  │ 命名管道 / Unix socket（ndjson 命令）            stdout（ndjson 事件）
  ▼                                                    ▲
dsh-plan-assistant-shell.exe（Rust，Tauri 2）
  ├─ 控制通道任务（tokio）：读命令 → 分发
  ├─ 全局热键：tauri-plugin-global-shortcut → toggle
  ├─ 主窗口 `quick`：无边框、置顶、不占任务栏、失焦即隐（可钉住）、随内容定高、跟随系统深浅色
  │    └─ 加载 http://<host>/plan-assistant/quick（远程页面）
  │         └─ window.planQuick 桥接（初始化脚本注入）
  ├─ 提醒卡片 `toast-<n>`：透明、无边框、置顶、showInactive、右下角堆叠 ≤ 3
  │    └─ 加载内置 toast.html
  │         └─ window.planToast 桥接
  └─ 自定义协议 `plan-quick://`：接收页面桥接调用（hide / pinned / open-panel / height / report / toast-*）
```

### 3.1 页面桥接：自定义协议 + eval，而不是 Tauri IPC

快速记录页是**远程页面**（`http://127.0.0.1:<port>` 或 Host 绑定的网卡地址），且自带严格 CSP
（`connect-src 'self'`）。Tauri 的 IPC（`invoke`）要求 capability 里枚举远程来源的 URL 模式，
而 Host 端口是动态的，难以可靠匹配。因此：

- **页面 → Rust**：初始化脚本在页面里定义 `window.planQuick` / `window.planToast`，各方法
  `fetch('http://plan-quick.localhost/<cmd>', {method:'POST', body})`（Windows 上 Tauri 把自定义
  协议映射为 `http://<scheme>.localhost`；macOS/Linux 为 `plan-quick://localhost`）。Rust 侧
  `register_uri_scheme_protocol` 处理并返回 JSON，响应带 `Access-Control-Allow-Origin: *`。
  页面 CSP 的 `connect-src` 追加 `http://plan-quick.localhost plan-quick:`。
- **Rust → 页面**：`webview.eval("window.planQuick._emit('theme', true)")` 之类，绕过事件权限系统。
- 优点：不向远程页面暴露任何 Tauri 命令；桥接面只有 7 个窄命令；与 dsh-pet 的 bridge 思路一致。

### 3.2 窗口行为（与 Electron 版逐项对应）

| 行为 | Electron 实现 | Tauri 实现 |
|---|---|---|
| 热键 | `globalShortcut.register('Alt+Space', toggle)` | `tauri_plugin_global_shortcut::register("Alt+Space")`，失败 → `hotkey-taken` |
| 唤起位置 | 光标所在显示器工作区居中 | `cursor_position()` + `monitor_from_point().work_area()`（Windows 取 `rcWork`，macOS 取 `visibleFrame`，都不含任务栏 / Dock / 菜单栏） |
| 尺寸 | 宽 640，高随内容 160–760，顶边不动 | `set_size` + `set_position` 钉住左上角 |
| 置顶 | `setAlwaysOnTop(true,'screen-saver')` | `always_on_top(true)` + `visible_on_all_workspaces(true)` |
| 不进任务栏 / Dock | 跳过任务栏 | `skip_taskbar(true)`（Windows）；macOS 上 tao 忽略它，改为 Accessory 激活策略（无 Dock 图标、不进 Cmd+Tab），`.app` 的 `LSUIElement` 再兜一层 |
| 失焦即隐 | `blur` 事件（未钉住时） | `WindowEvent::Focused(false)` |
| 键盘交还 | — | macOS：热键唤起时 tao 的 `set_focus` 会激活本应用，窗口收起后调用 `NSApplication.deactivate()` 把键盘还给原来的应用，否则按键会落空 |
| 拖拽 | `.qc-top { -webkit-app-region: drag }` | `.qc-top` 加 `data-tauri-drag-region` |
| 导航限制 | 只允许 Host 来源 | `on_navigation` 只放行 allowedOrigin |
| Esc 收起 | 页面调用 `planQuick.hide()` | 同左 |
| 跟随深浅色 | `nativeTheme` 事件 + 页面 `prefers-color-scheme` | WebView2 原生支持媒体查询；`ThemeChanged` 事件转发给页面 |
| 提醒卡片 `showInactive` | `win.showInactive()` | Windows：`ShowWindow(hwnd, SW_SHOWNOACTIVATE)`；macOS：卡片建为 `focusable(false)` + `accept_first_mouse(true)`（不会抢走快速窗口的键盘，首次点击即生效），用 `NSWindow.orderFrontRegardless` 显示 |
| 打开主窗口 | `shell.openExternal('dsh://open')` | `ShellExecuteW("dsh://open")` / `open` / `xdg-open` |
| 退出 | 通道关闭 / `quit` → `app.quit()`；退出前注销热键 | 同左；`RunEvent::Exit` 里 `unregister_all()` |
| 用户数据 | Electron 默认目录 | `%LOCALAPPDATA%\dsh-plan-assistant\companion`（不写进 node_modules）；macOS 由系统 WebKit 保存在 `~/Library/WebKit/` 下 |

## 4. 分发

```
dsh-plan-assistant（插件）
  optionalDependencies:
    dsh-plan-assistant-shell-win32-x64     os:[win32]   cpu:[x64]
    dsh-plan-assistant-shell-darwin-arm64  os:[darwin]  cpu:[arm64]
    dsh-plan-assistant-shell-darwin-x64    …
    dsh-plan-assistant-shell-linux-x64     …
```

每个平台包：`dsh-plan-assistant-shell[.exe]` + `NOTICE` + `package.json`。macOS 的包里不是裸二进制，而是一个最小的 `dsh-plan-assistant-shell.app`（`Contents/MacOS/dsh-plan-assistant-shell`、带 `LSUIElement` 与 `NSHighResolutionCapable` 的 `Info.plist`、图标）：Mac 上裸跑的可执行文件没有 Retina 缩放、会显示 Dock 图标，也没有 bundle 身份。`.app` 只是目录结构，由 `scripts/pack-shell.mjs` 在任何系统上都能生成。Host 侧解析顺序：

1. 配置 `companionExecutable` / 环境变量 `PLAN_QUICK_SHELL`（显式路径，调试与自建用）；
2. `require.resolve('dsh-plan-assistant-shell-<os>-<arch>/package.json')` 同目录下的可执行文件（macOS 优先取 `.app` 内的那个）；
3. 开发机回退：`companion/node_modules/electron/dist/electron[.exe]` + `companion/` 作为应用；
4. 都没有 → `phase: 'missing'`，面板提示"当前平台的原生壳尚未安装"。

状态对象新增 `backend: 'shell' | 'electron'`，面板与状态路由可见。

## 5. 构建与发布

- 本机：`cd shell && cargo build --release`（Windows 需要 Rust ≥ 1.94 与 MSVC；macOS 需要 Xcode 命令行工具）。
- 体积优化：`opt-level = "s"`、`lto = true`、`codegen-units = 1`、`panic = "abort"`、`strip = true`。
- CI：`.github/workflows/shell.yml` 在 `shell-v*` 标签上为五个平台构建并发布平台包（macOS/Linux 二进制不能在 Windows 上交叉编译；Intel 版在 ARM runner 上以 `--target x86_64-apple-darwin` 交叉构建）。GitHub 的构建产物不保留可执行位，发布任务先 `chmod +x` 再 `npm publish`。
- 发布脚本：`scripts/pack-shell.mjs` 把二进制（macOS 先装进 `.app`）、NOTICE 与 package.json 组装成平台包目录。
- macOS 之外的机器也能对 macOS 做类型检查：`rustup target add aarch64-apple-darwin && cargo check --target aarch64-apple-darwin`（`objc2-exception-helper` 的构建脚本需要面向 Apple 目标的 C 编译器，检查时可临时换成构建脚本为空的桩）。

## 6. 验证

1. `cargo build --release` 成功，记录体积。
2. `node --test`：quick-host 测试覆盖新的解析顺序（显式路径 → 平台包 → Electron 回退 → missing）与 macOS 的 `.app` 布局。
3. `node testkit/quick-smoke.mjs`：假 Host + 真实原生壳，经 CDP 驱动真实页面
  （WebView2 通过 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…` 开放 CDP），
   覆盖热键注册、auth 导航换 Cookie、渲染、录入待办、钉住/收起、高度自适应。
4. `PLAN_QUICK_SMOKE_PROTOCOL_ONLY=1 node testkit/quick-smoke.mjs`：WKWebView 没有 DevTools 端口，macOS 用这个模式——页面经桥接自行上报 `online`（证明自定义协议 fetch、auth 换 Cookie、加载存储都通），再用协议检查显示 / 收起 / 卡片。
5. `node testkit/toast-smoke.mjs`：提醒卡片能力上报 → 显示 → 按钮回报 → 撤回。
6. 真机：在 DSH 配置里设 `companionExecutable` 指向构建产物，重启 DSH，按 `Alt+Space`（macOS 上即 `⌥Space`）。

## 7. 不在本次范围

- 原生系统通知（`reminderChannel: "native"`）：先统一走卡片，能力上报 `native: false`；后续可接 `tauri-plugin-notification`。
- macOS 代码签名与公证、Windows 代码签名：CI 产出未签名的构建；签名在发布流程稳定后补（未签名的包经 npm 安装可直接运行，手动下载的需去掉隔离属性）。
