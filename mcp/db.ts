import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AiSession,
  AiTask,
  AiTool,
  DesktopStatus,
  SessionStatus,
  TaskStatus,
} from "./types.js";

const CURRENT_SCHEMA_VERSION = 2;
const APP_IDENTIFIER = "com.yangguangyuan.ai-task-control-console";
const SHARED_DATABASE_DIR = resolveSharedDatabaseDir();

type SessionRow = {
  id: string;
  name: string;
  tool: AiTool;
  workspace: string;
  status: SessionStatus;
  current_task_id: string | null;
  check_at: string | null;
  last_notified_at: string | null;
  notes: string;
  links: string;
  created_at: string;
  updated_at: string;
};

type TaskRow = {
  id: string;
  session_id: string;
  title: string;
  goal: string;
  status: TaskStatus;
  next_action: string;
  notes: string;
  links: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type CreateSessionArgs = {
  name: string;
  tool?: AiTool;
  workspace?: string;
  status?: SessionStatus;
  checkAt?: string | null;
  notes?: string;
  links?: string[];
};

export type CreateTaskArgs = {
  sessionId: string;
  title: string;
  goal?: string;
  status?: TaskStatus;
  nextAction?: string;
  notes?: string;
  links?: string[];
  sortOrder?: number | null;
};

export type UpdateSessionArgs = {
  id: string;
  name?: string;
  tool?: AiTool;
  workspace?: string;
  status?: SessionStatus;
  currentTaskId?: string | null;
  checkAt?: string | null;
  notes?: string;
  links?: string[];
};

export type UpdateTaskArgs = {
  id: string;
  title?: string;
  goal?: string;
  status?: TaskStatus;
  nextAction?: string;
  notes?: string;
  links?: string[];
  sortOrder?: number;
};

export function defaultDatabasePath() {
  if (process.platform === "darwin") {
    return join(
      homedir(),
      "Library",
      "Application Support",
      APP_IDENTIFIER,
      "ai-task-control-console.sqlite",
    );
  }

  if (process.platform === "win32") {
    return join(
      process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"),
      APP_IDENTIFIER,
      "ai-task-control-console.sqlite",
    );
  }

  return join(
    process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"),
    APP_IDENTIFIER,
    "ai-task-control-console.sqlite",
  );
}

export function resolveDatabasePath() {
  return process.env.AI_TASK_CONSOLE_DB || defaultDatabasePath();
}

export class TaskConsoleDb {
  readonly path: string;
  private readonly db: Database.Database;

  constructor(path = resolveDatabasePath()) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.exec(readSharedSql("connection-pragmas.sql"));
    this.init();
  }

  close() {
    this.db.close();
  }

  getStatus(): DesktopStatus {
    return {
      runtime: "mcp",
      databasePath: this.path,
      schemaVersion: this.getSchemaVersion(),
      sessions: this.count("sessions"),
      tasks: this.count("tasks"),
      dueSessions: this.countDueSessions(),
      waitingSessions: this.countWaitingSessions(),
      checkedAt: nowIso(),
    };
  }

  listSessions(status?: SessionStatus): AiSession[] {
    const rows = status
      ? this.db
          .prepare(
            `
            SELECT *
            FROM sessions
            WHERE status = ?
            ORDER BY
              CASE WHEN check_at IS NULL THEN 1 ELSE 0 END,
              check_at ASC,
              updated_at DESC
            `,
          )
          .all(status)
      : this.db
          .prepare(
            `
            SELECT *
            FROM sessions
            ORDER BY
              CASE WHEN check_at IS NULL THEN 1 ELSE 0 END,
              check_at ASC,
              updated_at DESC
            `,
          )
          .all();

    return rows.map((row) => mapSession(row as SessionRow));
  }

  listDueSessions(): AiSession[] {
    const rows = this.db
      .prepare(
        `
        SELECT *
        FROM sessions
        WHERE status NOT IN ('done', 'paused')
          AND (
            status IN ('waiting_review', 'needs_input', 'blocked')
            OR (check_at IS NOT NULL AND check_at <= ?)
          )
        ORDER BY
          CASE WHEN check_at IS NULL THEN 1 ELSE 0 END,
          check_at ASC,
          updated_at DESC
        `,
      )
      .all(nowIso());

    return rows.map((row) => mapSession(row as SessionRow));
  }

  getSession(id: string): AiSession {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE id = ?")
      .get(id) as SessionRow | undefined;
    if (!row) throw new Error(`Session not found: ${id}`);
    return mapSession(row);
  }

  createSession(input: CreateSessionArgs): AiSession {
    const id = randomUUID();
    const now = nowIso();
    this.db
      .prepare(
        `
        INSERT INTO sessions (
          id, name, tool, workspace, status, current_task_id, check_at,
          last_notified_at, notes, links, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?)
        `,
      )
      .run(
        id,
        input.name,
        input.tool ?? "codex",
        input.workspace ?? "",
        input.status ?? "running",
        input.checkAt ?? null,
        input.notes ?? "",
        encodeLinks(input.links ?? []),
        now,
        now,
      );

    return this.getSession(id);
  }

  updateSession(input: UpdateSessionArgs): AiSession {
    const current = this.getSession(input.id);

    if (input.currentTaskId) {
      const task = this.getTask(input.currentTaskId);
      if (task.sessionId !== input.id) {
        throw new Error("Current task must belong to the target session");
      }
    }

    this.db
      .prepare(
        `
        UPDATE sessions
        SET name = ?, tool = ?, workspace = ?, status = ?, current_task_id = ?,
            check_at = ?, notes = ?, links = ?, last_notified_at = NULL,
            updated_at = ?
        WHERE id = ?
        `,
      )
      .run(
        input.name ?? current.name,
        input.tool ?? current.tool,
        input.workspace ?? current.workspace,
        input.status ?? current.status,
        input.currentTaskId === undefined
          ? current.currentTaskId
          : input.currentTaskId,
        input.checkAt === undefined ? current.checkAt : input.checkAt,
        input.notes ?? current.notes,
        encodeLinks(input.links ?? current.links),
        nowIso(),
        input.id,
      );

    return this.getSession(input.id);
  }

  updateSessionStatus(
    id: string,
    status: SessionStatus,
    checkAt?: string | null,
  ): AiSession {
    const nextCheckAt =
      checkAt !== undefined
        ? checkAt
        : status === "waiting_review" || status === "needs_input"
          ? nowIso()
          : this.getSession(id).checkAt;

    this.db
      .prepare(
        `
        UPDATE sessions
        SET status = ?, check_at = ?, last_notified_at = NULL, updated_at = ?
        WHERE id = ?
        `,
      )
      .run(status, nextCheckAt, nowIso(), id);

    return this.getSession(id);
  }

  snoozeSession(id: string, minutes: number): AiSession {
    return this.updateSessionStatus(id, "running", isoAfterMinutes(minutes));
  }

  setSessionCheckTime(id: string, checkAt: string | null): AiSession {
    this.db
      .prepare(
        `
        UPDATE sessions
        SET check_at = ?, last_notified_at = NULL, updated_at = ?
        WHERE id = ?
        `,
      )
      .run(checkAt, nowIso(), id);

    return this.getSession(id);
  }

  restartSession(id: string, minutes = 15): AiSession {
    const tx = this.db.transaction(() => {
      const session = this.getSession(id);
      const now = nowIso();

      if (session.currentTaskId) {
        this.db
          .prepare("UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ?")
          .run(now, session.currentTaskId);
      }

      this.db
        .prepare(
          `
          UPDATE sessions
          SET status = 'running', check_at = ?, last_notified_at = NULL, updated_at = ?
          WHERE id = ?
          `,
        )
        .run(isoAfterMinutes(minutes), now, id);
    });

    tx();
    return this.getSession(id);
  }

  addSessionNote(id: string, note: string, append = true): AiSession {
    const session = this.getSession(id);
    const nextNotes = append
      ? [session.notes, note].filter(Boolean).join("\n\n")
      : note;

    this.db
      .prepare("UPDATE sessions SET notes = ?, updated_at = ? WHERE id = ?")
      .run(nextNotes, nowIso(), id);

    return this.getSession(id);
  }

  deleteSession(id: string) {
    this.getSession(id);
    const result = this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    return { id, deleted: result.changes > 0 };
  }

  listTasks(sessionId?: string): AiTask[] {
    const rows = sessionId
      ? this.db
          .prepare(
            "SELECT * FROM tasks WHERE session_id = ? ORDER BY sort_order ASC, created_at ASC",
          )
          .all(sessionId)
      : this.db
          .prepare(
            "SELECT * FROM tasks ORDER BY session_id ASC, sort_order ASC, created_at ASC",
          )
          .all();

    return rows.map((row) => mapTask(row as TaskRow));
  }

  getTask(id: string): AiTask {
    const row = this.db
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get(id) as TaskRow | undefined;
    if (!row) throw new Error(`Task not found: ${id}`);
    return mapTask(row);
  }

  createTask(input: CreateTaskArgs): AiTask {
    this.getSession(input.sessionId);
    const id = randomUUID();
    const now = nowIso();
    const sortOrder =
      input.sortOrder ??
      ((this.db
        .prepare(
          "SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM tasks WHERE session_id = ?",
        )
        .get(input.sessionId) as { next_order: number }).next_order ?? 1);

    this.db
      .prepare(
        `
        INSERT INTO tasks (
          id, session_id, title, goal, status, next_action, notes,
          links, sort_order, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        id,
        input.sessionId,
        input.title,
        input.goal ?? "",
        input.status ?? "queued",
        input.nextAction ?? "等待当前任务完成后推进",
        input.notes ?? "",
        encodeLinks(input.links ?? []),
        sortOrder,
        now,
        now,
      );

    return this.getTask(id);
  }

  updateTask(input: UpdateTaskArgs): AiTask {
    const current = this.getTask(input.id);
    this.db
      .prepare(
        `
        UPDATE tasks
        SET title = ?, goal = ?, status = ?, next_action = ?, notes = ?,
            links = ?, sort_order = ?, updated_at = ?
        WHERE id = ?
        `,
      )
      .run(
        input.title ?? current.title,
        input.goal ?? current.goal,
        input.status ?? current.status,
        input.nextAction ?? current.nextAction,
        input.notes ?? current.notes,
        encodeLinks(input.links ?? current.links),
        input.sortOrder ?? current.sortOrder,
        nowIso(),
        input.id,
      );

    return this.getTask(input.id);
  }

  updateTaskStatus(id: string, status: TaskStatus): AiTask {
    this.db
      .prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, nowIso(), id);
    return this.getTask(id);
  }

  deleteTask(id: string) {
    this.getTask(id);
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE sessions SET current_task_id = NULL, updated_at = ? WHERE current_task_id = ?",
        )
        .run(nowIso(), id);
      return this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    });

    const result = tx();
    return { id, deleted: result.changes > 0 };
  }

  promoteNextTask(sessionId: string) {
    const tx = this.db.transaction(() => {
      const session = this.getSession(sessionId);
      const nextTask = this.db
        .prepare(
          `
          SELECT *
          FROM tasks
          WHERE session_id = ? AND status IN ('queued', 'todo')
          ORDER BY sort_order ASC, created_at ASC
          LIMIT 1
          `,
        )
        .get(sessionId) as TaskRow | undefined;

      if (session.currentTaskId) {
        this.db
          .prepare("UPDATE tasks SET status = 'done', updated_at = ? WHERE id = ?")
          .run(nowIso(), session.currentTaskId);
      }

      if (!nextTask) {
        this.db
          .prepare(
            `
            UPDATE sessions
            SET current_task_id = NULL, status = 'idle', check_at = NULL, updated_at = ?
            WHERE id = ?
            `,
          )
          .run(nowIso(), sessionId);
        return;
      }

      const nextCheckAt = isoAfterMinutes(15);
      this.db
        .prepare("UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ?")
        .run(nowIso(), nextTask.id);
      this.db
        .prepare(
          `
          UPDATE sessions
          SET current_task_id = ?, status = 'running', check_at = ?,
              last_notified_at = NULL, updated_at = ?
          WHERE id = ?
          `,
        )
        .run(nextTask.id, nextCheckAt, nowIso(), sessionId);
    });

    tx();

    return {
      session: this.getSession(sessionId),
      tasks: this.listTasks(sessionId),
    };
  }

  completeSession(sessionId: string) {
    const tx = this.db.transaction(() => {
      const session = this.getSession(sessionId);
      if (session.currentTaskId) {
        this.db
          .prepare("UPDATE tasks SET status = 'done', updated_at = ? WHERE id = ?")
          .run(nowIso(), session.currentTaskId);
      }
      this.db
        .prepare(
          `
          UPDATE sessions
          SET status = 'done', check_at = NULL, last_notified_at = NULL, updated_at = ?
          WHERE id = ?
          `,
        )
        .run(nowIso(), sessionId);
    });

    tx();
    return this.getSession(sessionId);
  }

  private init() {
    this.db.exec(readSharedSql("schema_migrations.sql"));

    this.runMigration(1, () => {
      this.db.exec(readSharedSql("migrations/001_initial.sql"));
    });

    this.runMigration(2, () => {
      if (!this.columnExists("sessions", "last_notified_at")) {
        this.db.exec(readSharedSql("migrations/002_add_last_notified_at.sql"));
      }
      this.db.exec(readSharedSql("migrations/002_due_notifications_index.sql"));
    });

    this.setSetting("schema_version", String(CURRENT_SCHEMA_VERSION));
  }

  private runMigration(version: number, migration: () => void) {
    const row = this.db
      .prepare("SELECT version FROM schema_migrations WHERE version = ?")
      .get(version);
    if (row) return;

    const tx = this.db.transaction(() => {
      migration();
      this.db
        .prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)")
        .run(version, nowIso());
    });
    tx();
  }

  private columnExists(table: string, column: string) {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
    }>;
    return rows.some((row) => row.name === column);
  }

  private setSetting(key: string, value: string) {
    this.db
      .prepare(
        `
        INSERT INTO settings (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
        `,
      )
      .run(key, value, nowIso());
  }

  private getSchemaVersion() {
    const row = this.db
      .prepare("SELECT value FROM settings WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    return row ? Number(row.value) : CURRENT_SCHEMA_VERSION;
  }

  private count(table: "sessions" | "tasks") {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
      .get() as { count: number };
    return row.count;
  }

  private countDueSessions() {
    const row = this.db
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM sessions
        WHERE status NOT IN ('done', 'paused')
          AND (
            status IN ('waiting_review', 'needs_input', 'blocked')
            OR (check_at IS NOT NULL AND check_at <= ?)
          )
        `,
      )
      .get(nowIso()) as { count: number };
    return row.count;
  }

  private countWaitingSessions() {
    const row = this.db
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM sessions
        WHERE status = 'running'
          AND check_at IS NOT NULL
          AND check_at > ?
        `,
      )
      .get(nowIso()) as { count: number };
    return row.count;
  }
}

function mapSession(row: SessionRow): AiSession {
  return {
    id: row.id,
    name: row.name,
    tool: row.tool,
    workspace: row.workspace,
    status: row.status,
    currentTaskId: row.current_task_id,
    checkAt: row.check_at,
    lastNotifiedAt: row.last_notified_at,
    notes: row.notes,
    links: decodeLinks(row.links),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTask(row: TaskRow): AiTask {
  return {
    id: row.id,
    sessionId: row.session_id,
    title: row.title,
    goal: row.goal,
    status: row.status,
    nextAction: row.next_action,
    notes: row.notes,
    links: decodeLinks(row.links),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function encodeLinks(links: string[]) {
  return JSON.stringify(links);
}

function decodeLinks(value: string) {
  try {
    const links = JSON.parse(value);
    return Array.isArray(links) ? links.filter((link) => typeof link === "string") : [];
  } catch {
    return [];
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function isoAfterMinutes(minutes: number) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function resolveSharedDatabaseDir() {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), "shared", "database"),
    resolve(moduleDir, "..", "shared", "database"),
    resolve(moduleDir, "..", "..", "shared", "database"),
  ];

  const found = candidates.find((candidate) =>
    existsSync(join(candidate, "schema_migrations.sql")),
  );
  if (!found) {
    throw new Error(
      `Cannot find shared database migrations. Checked: ${candidates.join(", ")}`,
    );
  }

  return found;
}

function readSharedSql(relativePath: string) {
  return readFileSync(join(SHARED_DATABASE_DIR, relativePath), "utf8");
}
