import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const repoDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tempDir = mkdtempSync(join(tmpdir(), "ai-task-console-mcp-"));
const databasePath = join(tempDir, "test.sqlite");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(repoDir, "dist-mcp/server.js")],
  cwd: repoDir,
  env: {
    PATH: process.env.PATH ?? "",
    AI_TASK_CONSOLE_DB: databasePath,
  },
  stderr: "pipe",
});

const client = new Client({
  name: "ai-task-console-mcp-smoke-test",
  version: "0.1.0",
});

function structured(result) {
  if (result.isError) {
    throw new Error(JSON.stringify(result.content, null, 2));
  }

  if (result.structuredContent) return result.structuredContent;

  const text = result.content?.find((item) => item.type === "text")?.text;
  if (!text) throw new Error("Tool result did not include structured content");
  return JSON.parse(text);
}

async function callTool(name, args = {}) {
  return structured(await client.callTool({ name, arguments: args }));
}

try {
  await client.connect(transport);

  const tools = await client.listTools();
  const toolNames = new Set(tools.tools.map((tool) => tool.name));
  for (const expectedTool of [
    "get_desktop_status",
    "create_session",
    "enqueue_task",
    "promote_next_task",
    "snooze_session",
    "list_due_sessions",
    "complete_session",
  ]) {
    assert.equal(toolNames.has(expectedTool), true, `Missing tool: ${expectedTool}`);
  }

  const createdSession = await callTool("create_session", {
    name: "MCP smoke test",
    tool: "codex",
    workspace: repoDir,
    notes: "Created by automated MCP smoke test.",
  });
  assert.equal(createdSession.session.name, "MCP smoke test");

  const firstTask = await callTool("create_task", {
    sessionId: createdSession.session.id,
    title: "First local MCP task",
    goal: "Verify task creation.",
    status: "running",
  });
  assert.equal(firstTask.task.title, "First local MCP task");

  await callTool("update_session", {
    id: createdSession.session.id,
    currentTaskId: firstTask.task.id,
  });

  const queuedTask = await callTool("enqueue_task", {
    sessionId: createdSession.session.id,
    title: "Queued local MCP task",
    goal: "Verify queue promotion.",
  });
  assert.equal(queuedTask.task.status, "queued");

  const promoted = await callTool("promote_next_task", {
    sessionId: createdSession.session.id,
  });
  assert.equal(promoted.session.currentTaskId, queuedTask.task.id);
  assert.equal(
    promoted.tasks.find((task) => task.id === firstTask.task.id)?.status,
    "done",
  );

  const snoozed = await callTool("snooze_session", {
    id: createdSession.session.id,
    minutes: 5,
  });
  assert.equal(snoozed.session.status, "running");
  assert.ok(snoozed.session.checkAt);

  await callTool("update_session_status", {
    id: createdSession.session.id,
    status: "waiting_review",
  });
  const due = await callTool("list_due_sessions");
  assert.equal(
    due.sessions.some((session) => session.id === createdSession.session.id),
    true,
  );

  const completed = await callTool("complete_session", {
    sessionId: createdSession.session.id,
  });
  assert.equal(completed.session.status, "done");

  const status = await callTool("get_desktop_status");
  assert.equal(status.status.sessions, 1);
  assert.equal(status.status.tasks, 2);

  console.log(
    JSON.stringify(
      {
        ok: true,
        databasePath,
        tools: tools.tools.length,
        sessions: status.status.sessions,
        tasks: status.status.tasks,
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
  rmSync(tempDir, { recursive: true, force: true });
}
