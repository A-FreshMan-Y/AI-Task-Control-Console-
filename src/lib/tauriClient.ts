import { invoke } from "@tauri-apps/api/core";
import type {
  AiSession,
  AiTask,
  AppData,
  BackupData,
  CreateSessionInput,
  CreateTaskInput,
  DesktopStatus,
  ExportBackupResult,
  ImportBackupResult,
  ReminderScanResult,
  UpdateSessionInput,
  UpdateTaskInput,
} from "../types";

const STORAGE_KEY = "ai-task-control-console:v1";

function isTauriRuntime() {
  return "__TAURI_INTERNALS__" in window;
}

function emptyStore(): AppData {
  return { sessions: [], tasks: [] };
}

function readStore(): AppData {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return emptyStore();

  try {
    const store = JSON.parse(raw) as AppData;
    return {
      sessions: store.sessions.map((session) => ({
        ...session,
        lastNotifiedAt: session.lastNotifiedAt ?? null,
      })),
      tasks: store.tasks,
    };
  } catch {
    return emptyStore();
  }
}

function writeStore(store: AppData) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

function createId() {
  return crypto.randomUUID();
}

function nowIso() {
  return new Date().toISOString();
}

export async function loadAppData(): Promise<AppData> {
  if (isTauriRuntime()) {
    const [sessions, tasks] = await Promise.all([
      invoke<AiSession[]>("list_sessions"),
      invoke<AiTask[]>("list_tasks"),
    ]);

    return { sessions, tasks };
  }

  return readStore();
}

export async function getDesktopStatus(): Promise<DesktopStatus> {
  if (isTauriRuntime()) {
    return invoke<DesktopStatus>("get_desktop_status");
  }

  const store = readStore();
  const now = new Date();

  return {
    runtime: "browser",
    appDataDir: null,
    databasePath: null,
    backupDir: null,
    schemaVersion: 2,
    sessions: store.sessions.length,
    tasks: store.tasks.length,
    dueSessions: store.sessions.filter(
      (session) =>
        session.status !== "done" &&
        session.status !== "paused" &&
        ((session.checkAt && new Date(session.checkAt) <= now) ||
          ["waiting_review", "needs_input", "blocked"].includes(
            session.status,
          )),
    ).length,
    waitingSessions: store.sessions.filter(
      (session) =>
        session.status === "running" &&
        Boolean(session.checkAt) &&
        new Date(session.checkAt as string) > now,
    ).length,
    lastCheckedAt: nowIso(),
  };
}

export async function sendTestNotification() {
  if (isTauriRuntime()) {
    return invoke<void>("send_test_notification");
  }
}

export async function runReminderScanNow(): Promise<ReminderScanResult> {
  if (isTauriRuntime()) {
    return invoke<ReminderScanResult>("run_reminder_scan_now");
  }

  return {
    checkedAt: nowIso(),
    notified: 0,
  };
}

export async function createSession(input: CreateSessionInput) {
  if (isTauriRuntime()) {
    return invoke<AiSession>("create_session", { input });
  }

  const store = readStore();
  const session: AiSession = {
    ...input,
    id: createId(),
    currentTaskId: null,
    lastNotifiedAt: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  writeStore({ ...store, sessions: [...store.sessions, session] });
  return session;
}

export async function updateSession(input: UpdateSessionInput) {
  if (isTauriRuntime()) {
    return invoke<AiSession>("update_session", { input });
  }

  const store = readStore();
  const session = store.sessions.find((item) => item.id === input.id);
  if (!session) throw new Error("Session not found");

  const updated: AiSession = {
    ...session,
    ...input,
    updatedAt: nowIso(),
  };

  writeStore({
    ...store,
    sessions: store.sessions.map((item) =>
      item.id === updated.id ? updated : item,
    ),
  });

  return updated;
}

export async function deleteSession(id: string) {
  if (isTauriRuntime()) {
    return invoke<void>("delete_session", { id });
  }

  const store = readStore();
  writeStore({
    sessions: store.sessions.filter((item) => item.id !== id),
    tasks: store.tasks.filter((item) => item.sessionId !== id),
  });
}

export async function createTask(input: CreateTaskInput) {
  if (isTauriRuntime()) {
    return invoke<AiTask>("create_task", { input });
  }

  const store = readStore();
  const maxSortOrder = store.tasks
    .filter((task) => task.sessionId === input.sessionId)
    .reduce((max, task) => Math.max(max, task.sortOrder), 0);
  const task: AiTask = {
    ...input,
    id: createId(),
    sortOrder: input.sortOrder ?? maxSortOrder + 1,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  writeStore({ ...store, tasks: [...store.tasks, task] });
  return task;
}

export async function updateTask(input: UpdateTaskInput) {
  if (isTauriRuntime()) {
    return invoke<AiTask>("update_task", { input });
  }

  const store = readStore();
  const task = store.tasks.find((item) => item.id === input.id);
  if (!task) throw new Error("Task not found");

  const updated: AiTask = {
    ...task,
    ...input,
    updatedAt: nowIso(),
  };

  writeStore({
    ...store,
    tasks: store.tasks.map((item) => (item.id === updated.id ? updated : item)),
  });

  return updated;
}

export async function deleteTask(id: string) {
  if (isTauriRuntime()) {
    return invoke<void>("delete_task", { id });
  }

  const store = readStore();
  const task = store.tasks.find((item) => item.id === id);

  writeStore({
    sessions: store.sessions.map((session) =>
      session.currentTaskId === id
        ? { ...session, currentTaskId: null, updatedAt: nowIso() }
        : session,
    ),
    tasks: store.tasks.filter((item) => item.id !== id),
  });

  if (!task) return;
}

export async function reorderTask(taskId: string, direction: "up" | "down") {
  if (isTauriRuntime()) {
    return invoke<AppData>("reorder_task", { taskId, direction });
  }

  const store = readStore();
  const task = store.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("Task not found");

  const sessionTasks = store.tasks
    .filter((item) => item.sessionId === task.sessionId)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const index = sessionTasks.findIndex((item) => item.id === taskId);
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  const target = sessionTasks[targetIndex];

  if (index < 0 || !target) return store;

  const updatedTasks = store.tasks.map((item) => {
    if (item.id === task.id) {
      return { ...item, sortOrder: target.sortOrder, updatedAt: nowIso() };
    }

    if (item.id === target.id) {
      return { ...item, sortOrder: task.sortOrder, updatedAt: nowIso() };
    }

    return item;
  });

  const updatedStore = { ...store, tasks: updatedTasks };
  writeStore(updatedStore);
  return updatedStore;
}

export async function exportBackup(): Promise<ExportBackupResult> {
  if (isTauriRuntime()) {
    return invoke<ExportBackupResult>("export_backup");
  }

  const store = readStore();
  const data: BackupData = {
    ...store,
    schemaVersion: 2,
    exportedAt: nowIso(),
    settings: {
      schema_version: "2",
    },
  };

  return {
    filePath: null,
    data,
  };
}

export async function importBackupJson(
  json: string,
): Promise<ImportBackupResult> {
  if (isTauriRuntime()) {
    return invoke<ImportBackupResult>("import_backup_json", { json });
  }

  const data = JSON.parse(json) as BackupData;
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  const normalizedSessions = sessions.map((session) => ({
    ...session,
    lastNotifiedAt: session.lastNotifiedAt ?? null,
  }));
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  writeStore({ sessions: normalizedSessions, tasks });

  return {
    backupPath: null,
    importedAt: nowIso(),
    sessions: normalizedSessions.length,
    tasks: tasks.length,
  };
}

export async function promoteNextTask(sessionId: string) {
  if (isTauriRuntime()) {
    return invoke<AppData>("promote_next_task", { sessionId });
  }

  const store = readStore();
  const session = store.sessions.find((item) => item.id === sessionId);
  if (!session) throw new Error("Session not found");

  const nextTask = store.tasks
    .filter(
      (task) =>
        task.sessionId === sessionId &&
        (task.status === "queued" || task.status === "todo"),
    )
    .sort((a, b) => a.sortOrder - b.sortOrder)[0];

  if (!nextTask) return store;

  const updatedTasks = store.tasks.map((task) => {
    if (task.id === session.currentTaskId) {
      return { ...task, status: "done" as const, updatedAt: nowIso() };
    }

    if (task.id === nextTask.id) {
      return { ...task, status: "running" as const, updatedAt: nowIso() };
    }

    return task;
  });

  const updatedSessions = store.sessions.map((item) =>
    item.id === sessionId
      ? {
          ...item,
          status: "running" as const,
          currentTaskId: nextTask.id,
          checkAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          updatedAt: nowIso(),
        }
      : item,
  );

  const updatedStore = { sessions: updatedSessions, tasks: updatedTasks };
  writeStore(updatedStore);
  return updatedStore;
}
