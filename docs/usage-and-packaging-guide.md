# AI Task Control Console 使用与打包说明书

## 1. 适用范围

这份说明书面向当前本地第一版，覆盖三种使用方式：

- Web 预览：用浏览器打开 React/Vite 前端，适合快速体验界面。
- 桌面 App：用 Tauri 运行或打包成可双击启动的应用，适合正式日常使用。
- 本地 MCP Server：让 Codex / Claude Desktop 等 MCP Client 读写同一个本地 SQLite 任务库。

当前推荐的正式使用方式是：桌面 App 负责日常操作、提醒、托盘常驻和备份恢复；MCP Server 由 MCP Client 按需启动，并与桌面 App 共享 SQLite 数据库。

## 2. 准备环境

进入项目目录：

```bash
cd "/Users/yangguangyuan/Demo/AI Tools/ai-task-control-console"
```

安装 Node 依赖：

```bash
npm install
```

如果要运行或打包桌面 App，还需要安装 Rust / Cargo：

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

安装后重开终端，或执行：

```bash
source "$HOME/.cargo/env"
```

## 3. Web 预览怎么用

启动浏览器预览：

```bash
npm run dev
```

终端会显示 Vite 地址，通常是：

```text
http://localhost:5173
```

浏览器打开该地址即可使用。

需要注意：

- Web 预览运行在浏览器里，不使用 Tauri SQLite。
- Web 预览数据存在浏览器 `localStorage`，和正式桌面 App 的 SQLite 数据不是同一份。
- Web 预览没有系统通知、托盘常驻、关闭隐藏到托盘等桌面能力。
- Web 预览主要用于界面调试和快速体验，不建议作为正式任务数据入口。

构建 Web 静态产物：

```bash
npm run build
```

构建结果在：

```text
dist/
```

本地预览构建产物：

```bash
npm run preview
```

## 4. 桌面 App 怎么用

开发模式运行桌面 App：

```bash
npm run tauri dev
```

正式日常使用建议用桌面 App，因为它支持：

- SQLite 本地数据库
- 系统通知
- 后台提醒扫描
- 托盘常驻
- 关闭窗口隐藏到托盘
- JSON 备份导出
- JSON 导入恢复
- 桌面状态诊断

桌面 App 默认数据库路径：

```text
/Users/yangguangyuan/Library/Application Support/com.yangguangyuan.ai-task-control-console/ai-task-control-console.sqlite
```

备份目录：

```text
/Users/yangguangyuan/Library/Application Support/com.yangguangyuan.ai-task-control-console/backups
```

首次使用建议按这个顺序验收：

1. 创建一个会话。
2. 创建当前任务和后续队列任务。
3. 点击 5 / 10 / 15 / 30 分钟延后。
4. 把会话设置为“等我检查”，确认它进入“到点该看”。
5. 点击“测试通知”，授权 macOS 通知权限。
6. 点击“立即扫描”，确认提醒逻辑正常。
7. 关闭窗口，确认应用隐藏到托盘而不是退出。
8. 从托盘菜单恢复窗口。
9. 导出一次 JSON 备份。

## 5. MCP 怎么用

### 5.1 MCP 的启动方式

当前 MCP 是本地 stdio server，不需要部署服务器。

它默认不是随着桌面 App 启动，而是由 MCP Client 启动。例如 Codex 或 Claude Desktop 读到配置后，会执行：

```bash
node "/Users/yangguangyuan/Demo/AI Tools/ai-task-control-console/dist-mcp/server.js"
```

MCP Server 和桌面 App 共享同一个 SQLite 数据库。

### 5.2 构建 MCP Server

```bash
npm run mcp:build
```

构建结果：

```text
dist-mcp/server.js
```

运行 MCP smoke test：

```bash
npm run mcp:check
```

这个测试会使用临时 SQLite，不会污染真实任务数据。

### 5.3 MCP 数据库路径

默认数据库路径：

```text
/Users/yangguangyuan/Library/Application Support/com.yangguangyuan.ai-task-control-console/ai-task-control-console.sqlite
```

如果要指定其他数据库，可以设置环境变量：

```bash
AI_TASK_CONSOLE_DB="/path/to/ai-task-control-console.sqlite" node dist-mcp/server.js
```

### 5.4 MCP Client 配置示例

把下面配置加入支持 MCP 的客户端配置里。不同客户端的配置文件位置不一样，但结构大体类似：

```json
{
  "mcpServers": {
    "ai-task-control-console": {
      "command": "node",
      "args": [
        "/Users/yangguangyuan/Demo/AI Tools/ai-task-control-console/dist-mcp/server.js"
      ],
      "env": {
        "AI_TASK_CONSOLE_DB": "/Users/yangguangyuan/Library/Application Support/com.yangguangyuan.ai-task-control-console/ai-task-control-console.sqlite"
      }
    }
  }
}
```

配置后重启 MCP Client，然后让客户端列出可用 tools，应该能看到 `ai-task-control-console` 的工具。

### 5.5 MCP 可用工具

当前已提供 19 个 tools：

- `get_desktop_status`：读取数据库路径、schema 版本、会话数量和任务数量。
- `list_sessions`：列出会话。
- `list_due_sessions`：列出到点该看的会话。
- `create_session`：创建会话。
- `update_session`：编辑会话名称、工具、工作区、状态、检查时间、备注等。
- `update_session_status`：更新会话状态。
- `set_session_check_time`：设置或清空检查时间。
- `snooze_session`：延后 5 / 10 / 15 / 30 分钟。
- `restart_session`：重新启动会话。
- `complete_session`：完成会话。
- `delete_session`：删除会话和任务。
- `add_session_note`：追加或替换会话备注。
- `list_tasks`：列出任务。
- `create_task`：创建任务。
- `enqueue_task`：加入后续任务队列。
- `update_task`：编辑任务标题、目标、下一步动作、状态等。
- `update_task_status`：更新任务状态。
- `delete_task`：删除任务。
- `promote_next_task`：完成当前任务并推进下一个队列任务。

### 5.6 MCP 和桌面 App 同时使用

可以同时使用。当前 SQLite 连接会开启：

```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
```

桌面 App 和 MCP Server 复用 `shared/database/` 下同一套 schema / migration SQL。后续升级数据库结构时，需要新增共享 migration 文件，不要只在 Tauri 或 MCP 某一端单独改库结构。

## 6. macOS 打包说明

### 6.1 打包 `.app`

生成可双击运行的 macOS `.app`：

```bash
npm run tauri -- build --bundles app
```

生成结果：

```text
src-tauri/target/release/bundle/macos/AI Task Control Console.app
```

双击即可启动。

### 6.2 打包 `.dmg`

推荐使用项目脚本：

```bash
npm run build:dmg
```

生成结果：

```text
src-tauri/target/release/bundle/dmg/AI Task Control Console_0.1.0_aarch64.dmg
```

`build:dmg` 会先尝试 Tauri 原生 DMG 打包。如果 Finder AppleScript 美化步骤失败，脚本会自动清理临时 `rw.*.dmg` 文件，并用跳过 Finder 美化的方式重试。

如果手动运行 DMG 打包失败，可以先清理临时文件：

```bash
find src-tauri/target/release/bundle -type f -name 'rw.*.dmg' -delete
```

再重新运行：

```bash
npm run build:dmg
```

### 6.3 macOS 未签名 App 打开方式

当前应用未做 Apple Developer 签名和 notarization。内部测试时，如果 macOS Gatekeeper 拦截：

1. 在 Finder 里找到 `.app`。
2. 右键选择“打开”。
3. 在弹窗中再次确认“打开”。

正式对外分发前建议补：

- Apple Developer 账号
- Developer ID Application 证书
- notarization
- 正式图标

## 7. Windows 打包说明

Windows 安装包建议在 Windows 环境或 CI 里打包。

在 Windows 上执行：

```bash
npm install
npm run tauri -- build
```

发布前需要检查：

- `src-tauri/tauri.conf.json` 里的 `identifier` 保持稳定。
- `src-tauri/icons/icon.ico` 替换为正式图标。
- Windows 通知身份是否正常。
- 是否需要代码签名证书。

当前 MCP Server 是 Node stdio server。Windows 上也可以使用，但 MCP Client 配置里的路径要换成 Windows 绝对路径，例如：

```json
{
  "mcpServers": {
    "ai-task-control-console": {
      "command": "node",
      "args": [
        "C:\\Users\\you\\AI Tools\\ai-task-control-console\\dist-mcp\\server.js"
      ],
      "env": {
        "AI_TASK_CONSOLE_DB": "C:\\Users\\you\\AppData\\Roaming\\com.yangguangyuan.ai-task-control-console\\ai-task-control-console.sqlite"
      }
    }
  }
}
```

## 8. 发布前建议检查

每次发布前建议跑：

```bash
npm run mcp:build
npm run mcp:check
npm run build
source "$HOME/.cargo/env" && cargo check
```

macOS 打包前建议跑：

```bash
npm run tauri -- build --bundles app
npm run build:dmg
```

人工验收建议覆盖：

- 桌面 App 首次打开。
- 创建、编辑、删除会话。
- 创建、编辑、删除任务。
- 队列任务上移 / 下移。
- 延后提醒。
- 到点提醒和系统通知。
- 托盘显示、隐藏、退出。
- JSON 导出和导入恢复。
- MCP Client 读取会话。
- MCP Client 创建任务。
- MCP Client 延后或完成会话。

## 9. 常见问题

### Web 版和桌面版数据为什么不一样？

Web 预览使用浏览器 `localStorage`。桌面 App 使用 SQLite。正式使用请以桌面 App 的 SQLite 为准。

### MCP 需要部署服务器吗？

不需要。当前 MCP 是本地 stdio server，由 MCP Client 在本机启动。

### MCP 会不会自动跟着桌面 App 启动？

当前不会。第一版由 MCP Client 按配置启动。后续可以再做桌面 App 托管 MCP 进程。

### 我改了数据库结构要注意什么？

只改 `shared/database/` 下的共享 migration 文件，然后让 Tauri 和 MCP 都继续从共享 SQL 执行。不要在 `src-tauri` 或 `mcp` 某一端单独写一份不同的 schema。

### 打包后 MCP 会自动包含进去吗？

当前桌面 App 打包的是 Tauri 应用本体，MCP Server 是 Node 侧的本地 stdio server，需要保留项目里的 `dist-mcp/server.js` 并在 MCP Client 里配置。后续如果要面向普通用户分发，可以再做“桌面 App 内置/托管 MCP”的版本。
