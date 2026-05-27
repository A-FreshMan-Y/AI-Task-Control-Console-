import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";
import {
  TaskConsoleDb,
  isoAfterMinutes,
  type CreateSessionArgs,
  type CreateTaskArgs,
  type UpdateSessionArgs,
  type UpdateTaskArgs,
} from "./db.js";
import { aiTools, sessionStatuses, taskStatuses } from "./types.js";
import type { AiTool, SessionStatus, TaskStatus } from "./types.js";

type JsonPayload = Record<string, unknown>;

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const additive = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const update = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

const deleteMutation = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

const aiToolSchema = z.enum(aiTools as [AiTool, ...AiTool[]]);
const sessionStatusSchema = z.enum(
  sessionStatuses as [SessionStatus, ...SessionStatus[]],
);
const taskStatusSchema = z.enum(taskStatuses as [TaskStatus, ...TaskStatus[]]);
const isoDateTimeSchema = z.string().datetime({ offset: true });
const linksSchema = z.array(z.string()).default([]);

function ok(payload: JsonPayload): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function withDb<T>(callback: (db: TaskConsoleDb) => T): T {
  const db = new TaskConsoleDb();
  try {
    return callback(db);
  } finally {
    db.close();
  }
}

export function registerTaskConsoleTools(server: McpServer) {
  server.registerTool(
    "get_desktop_status",
    {
      title: "Get Desktop Status",
      description:
        "Read local AI Task Control Console database path, schema version, and task counts.",
      annotations: readOnly,
    },
    () =>
      ok({
        status: withDb((db) => db.getStatus()),
      }),
  );

  server.registerTool(
    "list_sessions",
    {
      title: "List Sessions",
      description: "List local AI work sessions, optionally filtered by status.",
      inputSchema: {
        status: sessionStatusSchema.optional(),
      },
      annotations: readOnly,
    },
    ({ status }) =>
      ok({
        sessions: withDb((db) => db.listSessions(status)),
      }),
  );

  server.registerTool(
    "list_due_sessions",
    {
      title: "List Due Sessions",
      description:
        "List sessions that are due for review or already need input, review, or unblock action.",
      annotations: readOnly,
    },
    () =>
      ok({
        sessions: withDb((db) => db.listDueSessions()),
      }),
  );

  server.registerTool(
    "create_session",
    {
      title: "Create Session",
      description: "Create a new local AI work session.",
      inputSchema: {
        name: z.string().trim().min(1),
        tool: aiToolSchema.default("codex"),
        workspace: z.string().default(""),
        status: sessionStatusSchema.default("running"),
        checkAt: isoDateTimeSchema.nullable().default(null),
        notes: z.string().default(""),
        links: linksSchema,
      },
      annotations: additive,
    },
    (input) =>
      ok({
        session: withDb((db) => db.createSession(input as CreateSessionArgs)),
      }),
  );

  server.registerTool(
    "update_session",
    {
      title: "Update Session",
      description:
        "Patch a session's name, tool, workspace, status, current task, check time, notes, or links.",
      inputSchema: {
        id: z.string().trim().min(1),
        name: z.string().trim().min(1).optional(),
        tool: aiToolSchema.optional(),
        workspace: z.string().optional(),
        status: sessionStatusSchema.optional(),
        currentTaskId: z.string().nullable().optional(),
        checkAt: isoDateTimeSchema.nullable().optional(),
        notes: z.string().optional(),
        links: z.array(z.string()).optional(),
      },
      annotations: update,
    },
    (input) =>
      ok({
        session: withDb((db) => db.updateSession(input as UpdateSessionArgs)),
      }),
  );

  server.registerTool(
    "update_session_status",
    {
      title: "Update Session Status",
      description:
        "Update a session status and optionally set its check time. waiting_review and needs_input default to due now.",
      inputSchema: {
        id: z.string().trim().min(1),
        status: sessionStatusSchema,
        checkAt: isoDateTimeSchema.nullable().optional(),
      },
      annotations: update,
    },
    ({ id, status, checkAt }) =>
      ok({
        session: withDb((db) => db.updateSessionStatus(id, status, checkAt)),
      }),
  );

  server.registerTool(
    "set_session_check_time",
    {
      title: "Set Session Check Time",
      description: "Set or clear a session review/reminder time.",
      inputSchema: {
        id: z.string().trim().min(1),
        checkAt: isoDateTimeSchema.nullable(),
      },
      annotations: update,
    },
    ({ id, checkAt }) =>
      ok({
        session: withDb((db) => db.setSessionCheckTime(id, checkAt)),
      }),
  );

  server.registerTool(
    "snooze_session",
    {
      title: "Snooze Session",
      description:
        "Move a session back to running and set its check time to 5, 10, 15, or 30 minutes from now.",
      inputSchema: {
        id: z.string().trim().min(1),
        minutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(30)]),
      },
      annotations: update,
    },
    ({ id, minutes }) =>
      ok({
        checkAt: isoAfterMinutes(minutes),
        session: withDb((db) => db.snoozeSession(id, minutes)),
      }),
  );

  server.registerTool(
    "restart_session",
    {
      title: "Restart Session",
      description:
        "Restart a session, mark the current task running when present, and schedule the next review.",
      inputSchema: {
        id: z.string().trim().min(1),
        minutes: z.number().int().min(1).max(1440).default(15),
      },
      annotations: update,
    },
    ({ id, minutes }) =>
      ok({
        session: withDb((db) => db.restartSession(id, minutes)),
      }),
  );

  server.registerTool(
    "complete_session",
    {
      title: "Complete Session",
      description:
        "Mark a session done and mark its current task done when there is one.",
      inputSchema: {
        sessionId: z.string().trim().min(1),
      },
      annotations: update,
    },
    ({ sessionId }) =>
      ok({
        session: withDb((db) => db.completeSession(sessionId)),
      }),
  );

  server.registerTool(
    "delete_session",
    {
      title: "Delete Session",
      description: "Delete a session and its tasks from the local database.",
      inputSchema: {
        id: z.string().trim().min(1),
      },
      annotations: deleteMutation,
    },
    ({ id }) =>
      ok({
        result: withDb((db) => db.deleteSession(id)),
      }),
  );

  server.registerTool(
    "add_session_note",
    {
      title: "Add Session Note",
      description: "Append or replace a session note.",
      inputSchema: {
        id: z.string().trim().min(1),
        note: z.string().trim().min(1),
        append: z.boolean().default(true),
      },
      annotations: additive,
    },
    ({ id, note, append }) =>
      ok({
        session: withDb((db) => db.addSessionNote(id, note, append)),
      }),
  );

  server.registerTool(
    "list_tasks",
    {
      title: "List Tasks",
      description: "List tasks, optionally for a single session.",
      inputSchema: {
        sessionId: z.string().trim().min(1).optional(),
      },
      annotations: readOnly,
    },
    ({ sessionId }) =>
      ok({
        tasks: withDb((db) => db.listTasks(sessionId)),
      }),
  );

  const createTaskInputSchema = {
    sessionId: z.string().trim().min(1),
    title: z.string().trim().min(1),
    goal: z.string().default(""),
    status: taskStatusSchema.default("queued"),
    nextAction: z.string().default("等待当前任务完成后推进"),
    notes: z.string().default(""),
    links: linksSchema,
    sortOrder: z.number().int().nullable().default(null),
  };

  function createTask(input: CreateTaskArgs) {
    return ok({
      task: withDb((db) => db.createTask(input)),
    });
  }

  server.registerTool(
    "create_task",
    {
      title: "Create Task",
      description: "Create a task for an existing session.",
      inputSchema: createTaskInputSchema,
      annotations: additive,
    },
    (input) => createTask(input as CreateTaskArgs),
  );

  server.registerTool(
    "enqueue_task",
    {
      title: "Enqueue Task",
      description: "Add a queued follow-up task to an existing session.",
      inputSchema: createTaskInputSchema,
      annotations: additive,
    },
    (input) =>
      createTask({
        ...(input as CreateTaskArgs),
        status: "queued",
      }),
  );

  server.registerTool(
    "update_task",
    {
      title: "Update Task",
      description:
        "Patch a task's title, goal, status, next action, notes, links, or queue order.",
      inputSchema: {
        id: z.string().trim().min(1),
        title: z.string().trim().min(1).optional(),
        goal: z.string().optional(),
        status: taskStatusSchema.optional(),
        nextAction: z.string().optional(),
        notes: z.string().optional(),
        links: z.array(z.string()).optional(),
        sortOrder: z.number().int().optional(),
      },
      annotations: update,
    },
    (input) =>
      ok({
        task: withDb((db) => db.updateTask(input as UpdateTaskArgs)),
      }),
  );

  server.registerTool(
    "update_task_status",
    {
      title: "Update Task Status",
      description: "Update a task status.",
      inputSchema: {
        id: z.string().trim().min(1),
        status: taskStatusSchema,
      },
      annotations: update,
    },
    ({ id, status }) =>
      ok({
        task: withDb((db) => db.updateTaskStatus(id, status)),
      }),
  );

  server.registerTool(
    "delete_task",
    {
      title: "Delete Task",
      description:
        "Delete a task and clear it as current task from any session that points at it.",
      inputSchema: {
        id: z.string().trim().min(1),
      },
      annotations: deleteMutation,
    },
    ({ id }) =>
      ok({
        result: withDb((db) => db.deleteTask(id)),
      }),
  );

  server.registerTool(
    "promote_next_task",
    {
      title: "Promote Next Task",
      description:
        "Complete the current task, promote the next queued/todo task to running, and schedule a 15 minute review.",
      inputSchema: {
        sessionId: z.string().trim().min(1),
      },
      annotations: update,
    },
    ({ sessionId }) => ok(withDb((db) => db.promoteNextTask(sessionId))),
  );
}
