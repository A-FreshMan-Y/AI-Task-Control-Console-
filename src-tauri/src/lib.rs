use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, State, WindowEvent};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;

struct AppState {
    db_path: PathBuf,
    db_lock: Mutex<()>,
}

const CURRENT_SCHEMA_VERSION: i64 = 2;
const CONNECTION_PRAGMAS_SQL: &str = include_str!("../../shared/database/connection-pragmas.sql");
const SCHEMA_MIGRATIONS_SQL: &str = include_str!("../../shared/database/schema_migrations.sql");
const MIGRATION_001_INITIAL_SQL: &str =
    include_str!("../../shared/database/migrations/001_initial.sql");
const MIGRATION_002_ADD_LAST_NOTIFIED_AT_SQL: &str =
    include_str!("../../shared/database/migrations/002_add_last_notified_at.sql");
const MIGRATION_002_DUE_NOTIFICATIONS_INDEX_SQL: &str =
    include_str!("../../shared/database/migrations/002_due_notifications_index.sql");

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiSession {
    id: String,
    name: String,
    tool: String,
    workspace: String,
    status: String,
    current_task_id: Option<String>,
    check_at: Option<String>,
    #[serde(default)]
    last_notified_at: Option<String>,
    notes: String,
    links: Vec<String>,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiTask {
    id: String,
    session_id: String,
    title: String,
    goal: String,
    status: String,
    next_action: String,
    notes: String,
    links: Vec<String>,
    sort_order: i64,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppData {
    sessions: Vec<AiSession>,
    tasks: Vec<AiTask>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupData {
    schema_version: i64,
    exported_at: String,
    settings: BTreeMap<String, String>,
    sessions: Vec<AiSession>,
    tasks: Vec<AiTask>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportBackupResult {
    file_path: String,
    data: BackupData,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportBackupResult {
    backup_path: String,
    imported_at: String,
    sessions: usize,
    tasks: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopStatus {
    runtime: String,
    app_data_dir: String,
    database_path: String,
    backup_dir: String,
    schema_version: i64,
    sessions: usize,
    tasks: usize,
    due_sessions: usize,
    waiting_sessions: usize,
    last_checked_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReminderScanResult {
    checked_at: String,
    notified: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateSessionInput {
    name: String,
    tool: String,
    workspace: String,
    status: String,
    #[serde(rename = "checkAt")]
    check_at: Option<String>,
    notes: String,
    links: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct UpdateSessionInput {
    id: String,
    name: String,
    tool: String,
    workspace: String,
    status: String,
    #[serde(rename = "currentTaskId")]
    current_task_id: Option<String>,
    #[serde(rename = "checkAt")]
    check_at: Option<String>,
    notes: String,
    links: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct CreateTaskInput {
    #[serde(rename = "sessionId")]
    session_id: String,
    title: String,
    goal: String,
    status: String,
    #[serde(rename = "nextAction")]
    next_action: String,
    notes: String,
    links: Vec<String>,
    #[serde(rename = "sortOrder")]
    sort_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct UpdateTaskInput {
    id: String,
    #[serde(rename = "sessionId")]
    session_id: String,
    title: String,
    goal: String,
    status: String,
    #[serde(rename = "nextAction")]
    next_action: String,
    notes: String,
    links: Vec<String>,
    #[serde(rename = "sortOrder")]
    sort_order: i64,
}

fn now_iso() -> String {
    Utc::now().to_rfc3339()
}

fn iso_after_minutes(minutes: i64) -> String {
    (Utc::now() + chrono::Duration::minutes(minutes)).to_rfc3339()
}

fn create_id() -> String {
    Uuid::new_v4().to_string()
}

fn encode_links(links: &[String]) -> Result<String, String> {
    serde_json::to_string(links).map_err(|error| error.to_string())
}

fn decode_links(value: String) -> Vec<String> {
    serde_json::from_str(&value).unwrap_or_default()
}

fn open_connection(state: &AppState) -> Result<Connection, String> {
    let connection = Connection::open(&state.db_path).map_err(|error| error.to_string())?;
    connection
        .execute_batch(CONNECTION_PRAGMAS_SQL)
        .map_err(|error| error.to_string())?;
    Ok(connection)
}

fn init_database(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(CONNECTION_PRAGMAS_SQL)?;
    connection.execute_batch(SCHEMA_MIGRATIONS_SQL)?;

    run_migration(connection, 1, |connection| {
        connection.execute_batch(MIGRATION_001_INITIAL_SQL)
    })?;

    run_migration(connection, 2, |connection| {
        if !column_exists(connection, "sessions", "last_notified_at")? {
            connection.execute_batch(MIGRATION_002_ADD_LAST_NOTIFIED_AT_SQL)?;
        }

        connection.execute_batch(MIGRATION_002_DUE_NOTIFICATIONS_INDEX_SQL)
    })?;

    set_setting(
        connection,
        "schema_version",
        &CURRENT_SCHEMA_VERSION.to_string(),
    )?;

    Ok(())
}

fn migration_applied(connection: &Connection, version: i64) -> rusqlite::Result<bool> {
    let value: Option<i64> = connection
        .query_row(
            "SELECT version FROM schema_migrations WHERE version = ?1",
            params![version],
            |row| row.get(0),
        )
        .optional()?;

    Ok(value.is_some())
}

fn run_migration<F>(connection: &Connection, version: i64, migration: F) -> rusqlite::Result<()>
where
    F: FnOnce(&Connection) -> rusqlite::Result<()>,
{
    if migration_applied(connection, version)? {
        return Ok(());
    }

    migration(connection)?;
    connection.execute(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
        params![version, now_iso()],
    )?;

    Ok(())
}

fn column_exists(connection: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = statement.query_map([], |row| row.get::<_, String>(1))?;

    for row in rows {
        if row? == column {
            return Ok(true);
        }
    }

    Ok(false)
}

fn set_setting(connection: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    connection.execute(
        "
        INSERT INTO settings (key, value, updated_at)
        VALUES (?1, ?2, ?3)
        ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at
        ",
        params![key, value, now_iso()],
    )?;

    Ok(())
}

fn read_sessions(connection: &Connection) -> Result<Vec<AiSession>, String> {
    let mut statement = connection
        .prepare(
            "
            SELECT id, name, tool, workspace, status, current_task_id, check_at,
                   last_notified_at, notes, links, created_at, updated_at
            FROM sessions
            ORDER BY
              CASE WHEN check_at IS NULL THEN 1 ELSE 0 END,
              check_at ASC,
              updated_at DESC
            ",
        )
        .map_err(|error| error.to_string())?;

    let rows = statement
        .query_map([], |row| {
            Ok(AiSession {
                id: row.get(0)?,
                name: row.get(1)?,
                tool: row.get(2)?,
                workspace: row.get(3)?,
                status: row.get(4)?,
                current_task_id: row.get(5)?,
                check_at: row.get(6)?,
                last_notified_at: row.get(7)?,
                notes: row.get(8)?,
                links: decode_links(row.get(9)?),
                created_at: row.get(10)?,
                updated_at: row.get(11)?,
            })
        })
        .map_err(|error| error.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

fn read_tasks(connection: &Connection) -> Result<Vec<AiTask>, String> {
    let mut statement = connection
        .prepare(
            "
            SELECT id, session_id, title, goal, status, next_action, notes,
                   links, sort_order, created_at, updated_at
            FROM tasks
            ORDER BY session_id ASC, sort_order ASC, created_at ASC
            ",
        )
        .map_err(|error| error.to_string())?;

    let rows = statement
        .query_map([], |row| {
            Ok(AiTask {
                id: row.get(0)?,
                session_id: row.get(1)?,
                title: row.get(2)?,
                goal: row.get(3)?,
                status: row.get(4)?,
                next_action: row.get(5)?,
                notes: row.get(6)?,
                links: decode_links(row.get(7)?),
                sort_order: row.get(8)?,
                created_at: row.get(9)?,
                updated_at: row.get(10)?,
            })
        })
        .map_err(|error| error.to_string())?;

    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

fn read_settings(connection: &Connection) -> Result<BTreeMap<String, String>, String> {
    let mut statement = connection
        .prepare("SELECT key, value FROM settings ORDER BY key ASC")
        .map_err(|error| error.to_string())?;

    let rows = statement
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|error| error.to_string())?;

    let mut settings = BTreeMap::new();
    for row in rows {
        let (key, value) = row.map_err(|error| error.to_string())?;
        settings.insert(key, value);
    }

    Ok(settings)
}

fn read_session(connection: &Connection, id: &str) -> Result<AiSession, String> {
    connection
        .query_row(
            "
            SELECT id, name, tool, workspace, status, current_task_id, check_at,
                   last_notified_at, notes, links, created_at, updated_at
            FROM sessions
            WHERE id = ?1
            ",
            params![id],
            |row| {
                Ok(AiSession {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    tool: row.get(2)?,
                    workspace: row.get(3)?,
                    status: row.get(4)?,
                    current_task_id: row.get(5)?,
                    check_at: row.get(6)?,
                    last_notified_at: row.get(7)?,
                    notes: row.get(8)?,
                    links: decode_links(row.get(9)?),
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            },
        )
        .map_err(|error| error.to_string())
}

fn read_task(connection: &Connection, id: &str) -> Result<AiTask, String> {
    connection
        .query_row(
            "
            SELECT id, session_id, title, goal, status, next_action, notes,
                   links, sort_order, created_at, updated_at
            FROM tasks
            WHERE id = ?1
            ",
            params![id],
            |row| {
                Ok(AiTask {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    title: row.get(2)?,
                    goal: row.get(3)?,
                    status: row.get(4)?,
                    next_action: row.get(5)?,
                    notes: row.get(6)?,
                    links: decode_links(row.get(7)?),
                    sort_order: row.get(8)?,
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            },
        )
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn list_sessions(state: State<AppState>) -> Result<Vec<AiSession>, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;
    read_sessions(&connection)
}

#[tauri::command]
fn list_tasks(state: State<AppState>) -> Result<Vec<AiTask>, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;
    read_tasks(&connection)
}

#[tauri::command]
fn create_session(
    state: State<AppState>,
    input: CreateSessionInput,
) -> Result<AiSession, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;
    let id = create_id();
    let now = now_iso();

    connection
        .execute(
            "
            INSERT INTO sessions (
                id, name, tool, workspace, status, current_task_id, check_at,
                last_notified_at, notes, links, created_at, updated_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, NULL, ?7, ?8, ?9, ?10)
            ",
            params![
                id,
                input.name,
                input.tool,
                input.workspace,
                input.status,
                input.check_at,
                input.notes,
                encode_links(&input.links)?,
                now,
                now
            ],
        )
        .map_err(|error| error.to_string())?;

    read_session(&connection, &id)
}

#[tauri::command]
fn update_session(
    state: State<AppState>,
    input: UpdateSessionInput,
) -> Result<AiSession, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;
    let now = now_iso();

    connection
        .execute(
            "
            UPDATE sessions
            SET name = ?2,
                tool = ?3,
                workspace = ?4,
                status = ?5,
                current_task_id = ?6,
                check_at = ?7,
                notes = ?8,
                links = ?9,
                updated_at = ?10,
                last_notified_at = NULL
            WHERE id = ?1
            ",
            params![
                input.id,
                input.name,
                input.tool,
                input.workspace,
                input.status,
                input.current_task_id,
                input.check_at,
                input.notes,
                encode_links(&input.links)?,
                now
            ],
        )
        .map_err(|error| error.to_string())?;

    read_session(&connection, &input.id)
}

#[tauri::command]
fn delete_session(state: State<AppState>, id: String) -> Result<(), String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;

    connection
        .execute("DELETE FROM sessions WHERE id = ?1", params![id])
        .map_err(|error| error.to_string())?;

    Ok(())
}

#[tauri::command]
fn create_task(state: State<AppState>, input: CreateTaskInput) -> Result<AiTask, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;
    let id = create_id();
    let now = now_iso();
    let sort_order = match input.sort_order {
        Some(value) => value,
        None => connection
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tasks WHERE session_id = ?1",
                params![input.session_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?,
    };

    connection
        .execute(
            "
            INSERT INTO tasks (
                id, session_id, title, goal, status, next_action, notes,
                links, sort_order, created_at, updated_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
            ",
            params![
                id,
                input.session_id,
                input.title,
                input.goal,
                input.status,
                input.next_action,
                input.notes,
                encode_links(&input.links)?,
                sort_order,
                now,
                now
            ],
        )
        .map_err(|error| error.to_string())?;

    read_task(&connection, &id)
}

#[tauri::command]
fn update_task(state: State<AppState>, input: UpdateTaskInput) -> Result<AiTask, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;
    let now = now_iso();

    connection
        .execute(
            "
            UPDATE tasks
            SET session_id = ?2,
                title = ?3,
                goal = ?4,
                status = ?5,
                next_action = ?6,
                notes = ?7,
                links = ?8,
                sort_order = ?9,
                updated_at = ?10
            WHERE id = ?1
            ",
            params![
                input.id,
                input.session_id,
                input.title,
                input.goal,
                input.status,
                input.next_action,
                input.notes,
                encode_links(&input.links)?,
                input.sort_order,
                now
            ],
        )
        .map_err(|error| error.to_string())?;

    read_task(&connection, &input.id)
}

#[tauri::command]
fn delete_task(state: State<AppState>, id: String) -> Result<(), String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;

    connection
        .execute(
            "UPDATE sessions SET current_task_id = NULL WHERE current_task_id = ?1",
            params![id],
        )
        .map_err(|error| error.to_string())?;

    connection
        .execute("DELETE FROM tasks WHERE id = ?1", params![id])
        .map_err(|error| error.to_string())?;

    Ok(())
}

#[tauri::command]
fn reorder_task(
    state: State<AppState>,
    task_id: String,
    direction: String,
) -> Result<AppData, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let mut connection = open_connection(&state)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let now = now_iso();

    let (session_id, sort_order): (String, i64) = transaction
        .query_row(
            "SELECT session_id, sort_order FROM tasks WHERE id = ?1",
            params![task_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| error.to_string())?;

    let comparison = if direction == "up" { "<" } else { ">" };
    let ordering = if direction == "up" { "DESC" } else { "ASC" };
    let query = format!(
        "
        SELECT id, sort_order
        FROM tasks
        WHERE session_id = ?1 AND sort_order {comparison} ?2
        ORDER BY sort_order {ordering}
        LIMIT 1
        "
    );

    let neighbor: Option<(String, i64)> = transaction
        .query_row(&query, params![session_id, sort_order], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()
        .map_err(|error| error.to_string())?;

    if let Some((neighbor_id, neighbor_sort_order)) = neighbor {
        transaction
            .execute(
                "UPDATE tasks SET sort_order = ?2, updated_at = ?3 WHERE id = ?1",
                params![task_id, neighbor_sort_order, now],
            )
            .map_err(|error| error.to_string())?;
        transaction
            .execute(
                "UPDATE tasks SET sort_order = ?2, updated_at = ?3 WHERE id = ?1",
                params![neighbor_id, sort_order, now],
            )
            .map_err(|error| error.to_string())?;
    }

    transaction.commit().map_err(|error| error.to_string())?;

    Ok(AppData {
        sessions: read_sessions(&connection)?,
        tasks: read_tasks(&connection)?,
    })
}

#[tauri::command]
fn promote_next_task(state: State<AppState>, session_id: String) -> Result<AppData, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let mut connection = open_connection(&state)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let now = now_iso();
    let next_check_at = iso_after_minutes(15);

    let current_task_id: Option<String> = transaction
        .query_row(
            "SELECT current_task_id FROM sessions WHERE id = ?1",
            params![session_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;

    let next_task_id: Option<String> = transaction
        .query_row(
            "
            SELECT id
            FROM tasks
            WHERE session_id = ?1 AND status IN ('queued', 'todo')
            ORDER BY sort_order ASC, created_at ASC
            LIMIT 1
            ",
            params![session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;

    if let Some(task_id) = current_task_id {
        transaction
            .execute(
                "UPDATE tasks SET status = 'done', updated_at = ?2 WHERE id = ?1",
                params![task_id, now],
            )
            .map_err(|error| error.to_string())?;
    }

    if let Some(task_id) = next_task_id {
        transaction
            .execute(
                "UPDATE tasks SET status = 'running', updated_at = ?2 WHERE id = ?1",
                params![task_id, now],
            )
            .map_err(|error| error.to_string())?;

        transaction
            .execute(
                "
                UPDATE sessions
                SET current_task_id = ?2,
                    status = 'running',
                    check_at = ?4,
                    updated_at = ?3
                WHERE id = ?1
                ",
                params![session_id, task_id, now, next_check_at],
            )
            .map_err(|error| error.to_string())?;
    } else {
        transaction
            .execute(
                "
                UPDATE sessions
                SET current_task_id = NULL,
                    status = 'idle',
                    check_at = NULL,
                    updated_at = ?2
                WHERE id = ?1
                ",
                params![session_id, now],
            )
            .map_err(|error| error.to_string())?;
    }

    transaction.commit().map_err(|error| error.to_string())?;

    Ok(AppData {
        sessions: read_sessions(&connection)?,
        tasks: read_tasks(&connection)?,
    })
}

#[tauri::command]
fn build_backup_data(connection: &Connection) -> Result<BackupData, String> {
    let settings = read_settings(&connection)?;
    let schema_version = settings
        .get("schema_version")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(CURRENT_SCHEMA_VERSION);

    Ok(BackupData {
        schema_version,
        exported_at: now_iso(),
        settings,
        sessions: read_sessions(&connection)?,
        tasks: read_tasks(&connection)?,
    })
}

fn write_backup_file(state: &AppState, data: &BackupData, prefix: &str) -> Result<String, String> {
    let backup_dir = state
        .db_path
        .parent()
        .ok_or_else(|| "Cannot resolve app data directory".to_string())?
        .join("backups");
    fs::create_dir_all(&backup_dir).map_err(|error| error.to_string())?;
    let file_name = format!(
        "ai-task-control-console-{prefix}-{}.json",
        Utc::now().format("%Y%m%d-%H%M%S")
    );
    let file_path = backup_dir.join(file_name);
    let json = serde_json::to_string_pretty(data).map_err(|error| error.to_string())?;
    fs::write(&file_path, json).map_err(|error| error.to_string())?;

    Ok(file_path.to_string_lossy().to_string())
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn install_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
    let hide_item = MenuItem::with_id(app, "hide", "隐藏窗口", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &hide_item, &quit_item])?;

    TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("AI Task Control Console")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app),
            "hide" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

fn install_window_close_handler(app: &tauri::App) {
    if let Some(window) = app.get_webview_window("main") {
        let window_to_hide = window.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window_to_hide.hide();
            }
        });
    }
}

fn parse_due_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|datetime| datetime.with_timezone(&Utc))
}

fn send_due_notifications(app: &tauri::AppHandle, db_path: &PathBuf) -> Result<usize, String> {
    let connection = Connection::open(db_path).map_err(|error| error.to_string())?;
    connection
        .execute_batch(CONNECTION_PRAGMAS_SQL)
        .map_err(|error| error.to_string())?;
    init_database(&connection).map_err(|error| error.to_string())?;

    let now = Utc::now();
    let due_sessions = {
        let mut statement = connection
            .prepare(
                "
                SELECT id, name, status, check_at, last_notified_at
                FROM sessions
                WHERE status NOT IN ('done', 'paused')
                  AND (
                    status IN ('waiting_review', 'needs_input', 'blocked')
                    OR (check_at IS NOT NULL AND check_at <= ?1)
                  )
                  AND (
                    last_notified_at IS NULL
                    OR check_at IS NULL
                    OR last_notified_at < check_at
                  )
                ORDER BY
                  CASE WHEN check_at IS NULL THEN 1 ELSE 0 END,
                  check_at ASC,
                  updated_at DESC
                LIMIT 5
                ",
            )
            .map_err(|error| error.to_string())?;

        let rows = statement
            .query_map(params![now.to_rfc3339()], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })
            .map_err(|error| error.to_string())?;

        let mut sessions = Vec::new();
        for row in rows {
            let (id, name, status, check_at, last_notified_at) =
                row.map_err(|error| error.to_string())?;

            let due_by_time = check_at
                .as_deref()
                .and_then(parse_due_time)
                .is_some_and(|check_at| check_at <= now);
            let due_by_status =
                matches!(status.as_str(), "waiting_review" | "needs_input" | "blocked");
            let already_notified = last_notified_at
                .as_deref()
                .and_then(parse_due_time)
                .is_some_and(|last_notified_at| {
                    check_at
                        .as_deref()
                        .and_then(parse_due_time)
                        .is_none_or(|check_at| last_notified_at >= check_at)
                });

            if (due_by_time || due_by_status) && !already_notified {
                sessions.push((id, name, status));
            }
        }

        sessions
    };

    let notified_count = due_sessions.len();

    for (id, name, status) in due_sessions {
        let body = match status.as_str() {
            "needs_input" => "这个会话需要你补充信息。",
            "blocked" => "这个会话处于阻塞状态，需要你处理。",
            _ => "检查 AI 输出并决定是否继续等待。",
        };

        let _ = app
            .notification()
            .builder()
            .title(format!("到点该看：{name}"))
            .body(body)
            .show();

        connection
            .execute(
                "
                UPDATE sessions
                SET last_notified_at = ?2,
                    updated_at = updated_at
                WHERE id = ?1
                ",
                params![id, now.to_rfc3339()],
            )
            .map_err(|error| error.to_string())?;
    }

    Ok(notified_count)
}

fn start_background_reminder(app: tauri::AppHandle, db_path: PathBuf) {
    thread::spawn(move || loop {
        let _ = send_due_notifications(&app, &db_path);
        thread::sleep(Duration::from_secs(30));
    });
}

fn count_due_sessions(connection: &Connection) -> Result<usize, String> {
    let now = now_iso();
    let count: i64 = connection
        .query_row(
            "
            SELECT COUNT(*)
            FROM sessions
            WHERE status NOT IN ('done', 'paused')
              AND (
                status IN ('waiting_review', 'needs_input', 'blocked')
                OR (check_at IS NOT NULL AND check_at <= ?1)
              )
            ",
            params![now],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;

    Ok(count as usize)
}

fn count_waiting_sessions(connection: &Connection) -> Result<usize, String> {
    let now = now_iso();
    let count: i64 = connection
        .query_row(
            "
            SELECT COUNT(*)
            FROM sessions
            WHERE status = 'running'
              AND check_at IS NOT NULL
              AND check_at > ?1
            ",
            params![now],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;

    Ok(count as usize)
}

#[tauri::command]
fn get_desktop_status(state: State<AppState>) -> Result<DesktopStatus, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;
    let settings = read_settings(&connection)?;
    let schema_version = settings
        .get("schema_version")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(CURRENT_SCHEMA_VERSION);
    let sessions = read_sessions(&connection)?;
    let tasks = read_tasks(&connection)?;
    let app_data_dir = state
        .db_path
        .parent()
        .ok_or_else(|| "Cannot resolve app data directory".to_string())?
        .to_path_buf();
    let backup_dir = app_data_dir.join("backups");

    Ok(DesktopStatus {
        runtime: "tauri".to_string(),
        app_data_dir: app_data_dir.to_string_lossy().to_string(),
        database_path: state.db_path.to_string_lossy().to_string(),
        backup_dir: backup_dir.to_string_lossy().to_string(),
        schema_version,
        sessions: sessions.len(),
        tasks: tasks.len(),
        due_sessions: count_due_sessions(&connection)?,
        waiting_sessions: count_waiting_sessions(&connection)?,
        last_checked_at: now_iso(),
    })
}

#[tauri::command]
fn send_test_notification(app: tauri::AppHandle) -> Result<(), String> {
    app.notification()
        .builder()
        .title("AI Task Control Console")
        .body("测试通知已发送。")
        .show()
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn run_reminder_scan_now(
    app: tauri::AppHandle,
    state: State<AppState>,
) -> Result<ReminderScanResult, String> {
    let notified = send_due_notifications(&app, &state.db_path)?;

    Ok(ReminderScanResult {
        checked_at: now_iso(),
        notified,
    })
}

#[tauri::command]
fn export_backup(state: State<AppState>) -> Result<ExportBackupResult, String> {
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let connection = open_connection(&state)?;
    let data = build_backup_data(&connection)?;
    let file_path = write_backup_file(&state, &data, "backup")?;

    Ok(ExportBackupResult {
        file_path,
        data,
    })
}

#[tauri::command]
fn import_backup_json(state: State<AppState>, json: String) -> Result<ImportBackupResult, String> {
    let mut data: BackupData = serde_json::from_str(&json).map_err(|error| error.to_string())?;
    let _lock = state.db_lock.lock().map_err(|error| error.to_string())?;
    let mut connection = open_connection(&state)?;
    init_database(&connection).map_err(|error| error.to_string())?;
    let current_data = build_backup_data(&connection)?;
    let backup_path = write_backup_file(&state, &current_data, "pre-import")?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let imported_at = now_iso();
    let sessions_count = data.sessions.len();
    let tasks_count = data.tasks.len();

    transaction
        .execute_batch(
            "
            DELETE FROM tasks;
            DELETE FROM sessions;
            DELETE FROM settings;
            ",
        )
        .map_err(|error| error.to_string())?;

    for session in data.sessions.drain(..) {
        transaction
            .execute(
                "
                INSERT INTO sessions (
                    id, name, tool, workspace, status, current_task_id, check_at,
                    last_notified_at, notes, links, created_at, updated_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                ",
                params![
                    session.id,
                    session.name,
                    session.tool,
                    session.workspace,
                    session.status,
                    session.current_task_id,
                    session.check_at,
                    session.last_notified_at,
                    session.notes,
                    encode_links(&session.links)?,
                    session.created_at,
                    session.updated_at,
                ],
            )
            .map_err(|error| error.to_string())?;
    }

    for task in data.tasks.drain(..) {
        transaction
            .execute(
                "
                INSERT INTO tasks (
                    id, session_id, title, goal, status, next_action, notes,
                    links, sort_order, created_at, updated_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                ",
                params![
                    task.id,
                    task.session_id,
                    task.title,
                    task.goal,
                    task.status,
                    task.next_action,
                    task.notes,
                    encode_links(&task.links)?,
                    task.sort_order,
                    task.created_at,
                    task.updated_at,
                ],
            )
            .map_err(|error| error.to_string())?;
    }

    for (key, value) in data.settings {
        transaction
            .execute(
                "
                INSERT INTO settings (key, value, updated_at)
                VALUES (?1, ?2, ?3)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at
                ",
                params![key, value, imported_at],
            )
            .map_err(|error| error.to_string())?;
    }

    transaction
        .execute(
            "
            INSERT INTO settings (key, value, updated_at)
            VALUES ('schema_version', ?1, ?2)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            ",
            params![CURRENT_SCHEMA_VERSION.to_string(), imported_at],
        )
        .map_err(|error| error.to_string())?;

    transaction.commit().map_err(|error| error.to_string())?;

    Ok(ImportBackupResult {
        backup_path,
        imported_at,
        sessions: sessions_count,
        tasks: tasks_count,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&app_data_dir)?;
            let db_path = app_data_dir.join("ai-task-control-console.sqlite");
            let connection = Connection::open(&db_path)?;
            connection.execute_batch(CONNECTION_PRAGMAS_SQL)?;
            init_database(&connection)?;
            install_tray(app)?;
            install_window_close_handler(app);
            start_background_reminder(app.handle().clone(), db_path.clone());
            app.manage(AppState {
                db_path,
                db_lock: Mutex::new(()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_sessions,
            list_tasks,
            create_session,
            update_session,
            delete_session,
            create_task,
            update_task,
            delete_task,
            reorder_task,
            promote_next_task,
            get_desktop_status,
            send_test_notification,
            run_reminder_scan_now,
            export_backup,
            import_backup_json
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
