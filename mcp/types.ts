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

export type DesktopStatus = {
  runtime: "mcp";
  databasePath: string;
  schemaVersion: number;
  sessions: number;
  tasks: number;
  dueSessions: number;
  waitingSessions: number;
  checkedAt: string;
};

export const sessionStatuses: SessionStatus[] = [
  "idle",
  "running",
  "waiting_review",
  "needs_input",
  "blocked",
  "paused",
  "done",
];

export const taskStatuses: TaskStatus[] = [
  "todo",
  "queued",
  "running",
  "waiting_review",
  "needs_input",
  "paused",
  "done",
];

export const aiTools: AiTool[] = ["codex", "claude", "chatgpt", "other"];
