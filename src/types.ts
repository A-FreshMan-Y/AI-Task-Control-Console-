export type AiTool = "codex" | "claude" | "chatgpt" | "other";

export type SessionStatus =
  | "idle"
  | "running"
  | "waiting_review"
  | "needs_input"
  | "blocked"
  | "paused"
  | "done";

export type TaskStatus =
  | "todo"
  | "queued"
  | "running"
  | "waiting_review"
  | "needs_input"
  | "paused"
  | "done";

export type AiSession = {
  id: string;
  name: string;
  tool: AiTool;
  workspace: string;
  status: SessionStatus;
  currentTaskId: string | null;
  checkAt: string | null;
  lastNotifiedAt: string | null;
  notes: string;
  links: string[];
  createdAt: string;
  updatedAt: string;
};

export type AiTask = {
  id: string;
  sessionId: string;
  title: string;
  goal: string;
  status: TaskStatus;
  nextAction: string;
  notes: string;
  links: string[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type CreateSessionInput = {
  name: string;
  tool: AiTool;
  workspace: string;
  status: SessionStatus;
  checkAt: string | null;
  notes: string;
  links: string[];
};

export type UpdateSessionInput = Omit<
  AiSession,
  "createdAt" | "updatedAt" | "lastNotifiedAt"
>;

export type CreateTaskInput = {
  sessionId: string;
  title: string;
  goal: string;
  status: TaskStatus;
  nextAction: string;
  notes: string;
  links: string[];
  sortOrder?: number | null;
};

export type UpdateTaskInput = Omit<AiTask, "createdAt" | "updatedAt">;

export type AppData = {
  sessions: AiSession[];
  tasks: AiTask[];
};

export type BackupData = AppData & {
  schemaVersion: number;
  exportedAt: string;
  settings: Record<string, string>;
};

export type ExportBackupResult = {
  filePath: string | null;
  data: BackupData;
};

export type ImportBackupResult = {
  backupPath: string | null;
  importedAt: string;
  sessions: number;
  tasks: number;
};

export type DesktopStatus = {
  runtime: "tauri" | "browser";
  appDataDir: string | null;
  databasePath: string | null;
  backupDir: string | null;
  schemaVersion: number;
  sessions: number;
  tasks: number;
  dueSessions: number;
  waitingSessions: number;
  lastCheckedAt: string;
};

export type ReminderScanResult = {
  checkedAt: string;
  notified: number;
};
