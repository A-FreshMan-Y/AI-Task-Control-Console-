# AI Task Control Console

本地优先的 AI 并行任务控制台，用来管理多个 Codex / Claude / ChatGPT 会话的等待、检查和下一步动作。

完整使用和打包说明见：[docs/usage-and-packaging-guide.md](/Users/yangguangyuan/Demo/AI%20Tools/ai-task-control-console/docs/usage-and-packaging-guide.md)

## 技术栈

- Tauri 2
- React
- Vite
- TypeScript
- SQLite
- Tauri notification plugin

## 本地开发

先安装前端依赖：

```bash
npm install
```

仅预览前端：

```bash
npm run dev
```

运行桌面应用需要先安装 Rust 和 Cargo：

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

安装完成并重开终端后运行：

```bash
npm run tauri dev
```

## 当前范围

- 会话创建
- 会话编辑
- 当前任务
- 当前任务编辑
- 后续任务队列
- 后续任务上移 / 下移
- “我现在只做 / 到点该看 / 等待中”三个核心区块
- 状态切换
- 重新启动当前会话 / 任务
- 5 / 10 / 15 / 30 分钟延后提醒
- Tauri SQLite 命令层
- 系统通知插件接入
- JSON 备份导出
- JSON 导入恢复
- SQLite migration
- 托盘常驻
- 关闭窗口时隐藏到托盘
- Rust 后台提醒循环
- 桌面状态诊断
- 测试通知和立即提醒扫描
- 本地 stdio MCP Server

## 数据存储

桌面版会把 SQLite 数据库写入 Tauri app data directory，数据库文件名为：

```text
/Users/yangguangyuan/Library/Application Support/com.yangguangyuan.ai-task-control-console/ai-task-control-console.sqlite
```

备份导出会写入 app data directory 下的 `backups/` 目录。

JSON 导入恢复会先在 `backups/` 目录写入一次 `pre-import` 备份，然后再覆盖恢复导入文件里的会话和任务。第一版导入策略是 replace，后续可以再加 merge。

SQLite 连接会开启 `foreign_keys`、`journal_mode = WAL` 和 `busy_timeout = 5000`，用于支持桌面 App 与本地 MCP Server 同时访问数据库。

数据库 schema 和 migration 放在 `shared/database/`，Tauri 桌面端和 MCP Server 复用同一套 SQL 文件。后续升级数据库结构时，应新增共享 migration 文件，并让两端继续从这里执行，不要在某一端单独改库结构。

## 本地 MCP Server

第一版 MCP 是本地 stdio server，不需要部署服务器。它默认由 Codex、Claude Desktop 等 MCP Client 按配置启动，不随着桌面 App 启动。桌面 App 和 MCP Server 共享同一个本地 SQLite 文件。

先构建 MCP server：

```bash
npm run mcp:build
```

运行 smoke test：

```bash
npm run mcp:check
```

MCP 默认数据库路径：

```text
/Users/yangguangyuan/Library/Application Support/com.yangguangyuan.ai-task-control-console/ai-task-control-console.sqlite
```

可以用环境变量覆盖：

```bash
AI_TASK_CONSOLE_DB="/path/to/ai-task-control-console.sqlite" node dist-mcp/server.js
```

MCP Client 配置示例：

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

已提供的第一批 tools：

- `get_desktop_status`
- `list_sessions`
- `list_due_sessions`
- `create_session`
- `update_session`
- `update_session_status`
- `set_session_check_time`
- `snooze_session`
- `restart_session`
- `complete_session`
- `delete_session`
- `add_session_note`
- `list_tasks`
- `create_task`
- `enqueue_task`
- `update_task`
- `update_task_status`
- `delete_task`
- `promote_next_task`

## 打包桌面 App

生成可双击运行的 macOS `.app`：

```bash
npm run tauri -- build --bundles app
```

生成结果：

```text
src-tauri/target/release/bundle/macos/AI Task Control Console.app
```

生成 `.dmg` 安装包：

```bash
npm run build:dmg
```

`build:dmg` 会先尝试 Tauri 原生 DMG 打包；如果 Finder AppleScript 美化步骤失败，会自动清理 `rw.*.dmg` 临时文件，并用跳过 Finder 美化的方式生成可安装 DMG。

生成结果：

```text
src-tauri/target/release/bundle/dmg/AI Task Control Console_0.1.0_aarch64.dmg
```

如果手动运行 `npm run tauri -- build --bundles dmg` 失败，先清理 `src-tauri/target/release/bundle/**/rw.*.dmg`。这些是失败后留下的临时镜像，若残留在 `bundle/macos`，下一次打包会把它们误塞进新镜像，可能导致“设备上无剩余空间”。

## 真实桌面验收清单

打包后建议按下面顺序验收：

1. 双击打开：

```text
src-tauri/target/release/bundle/macos/AI Task Control Console.app
```

2. 在“桌面状态”面板确认：

- 运行模式显示为“桌面 App”。
- 数据库路径指向 Tauri app data directory。
- Schema 显示为当前版本。
- 会话 / 任务数量能随操作变化。

3. 点击“测试通知”。

- macOS 可能首次询问通知权限。
- 授权后应看到系统通知。

4. 创建一个检查时间很近的会话，或把会话标记为“等我检查”。

- 会话应进入“到点该看”。
- 点击“立即扫描”应触发后台提醒扫描。

5. 验证关闭隐藏和托盘：

- 点击窗口关闭按钮后，窗口应隐藏而不是退出。
- 从托盘菜单选择“显示窗口”应恢复窗口。
- 从托盘菜单选择“退出”才真正退出应用。

6. 验证备份恢复：

- 点击导出备份，确认 `backups/` 目录出现 JSON 文件。
- 导入一个备份 JSON，确认导入前会自动生成 `pre-import` 备份。

7. 验证 DMG：

- 打开 `src-tauri/target/release/bundle/dmg/AI Task Control Console_0.1.0_aarch64.dmg`。
- 将 App 拖入 Applications 后启动。

## 版本、图标和签名

- App 名称：`AI Task Control Console`
- 当前版本：`0.1.0`
- 版本号需要同时维护 `package.json`、`src-tauri/Cargo.toml` 和 `src-tauri/tauri.conf.json`。
- 当前图标仍使用 Tauri 默认生成图标，正式发布前应替换 `src-tauri/icons/` 下的 `.icns`、`.ico` 和 PNG 图标。
- macOS 未签名 App 首次打开可能被 Gatekeeper 拦截。内部测试可通过 Finder 右键选择“打开”；正式分发应准备 Apple Developer 签名和 notarization。

## Windows 打包准备

Windows 安装包建议在 Windows 环境或 CI 中生成：

```bash
npm install
npm run tauri -- build
```

发布前需要检查：

- `identifier` 保持稳定。
- `icon.ico` 已替换为正式图标。
- Windows 通知需要正确应用身份。
- 正式分发建议准备代码签名证书。

## MCP 后续方向

当前 MCP 已进入本地第一版范围。后续可以考虑让桌面 App 提供“复制 MCP 配置”“检查 MCP 连接状态”，或由桌面 App 托管 MCP 进程；第一版先保持由 MCP Client 启动，结构更简单，也更符合 stdio MCP 的常见用法。
