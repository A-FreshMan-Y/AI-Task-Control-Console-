import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Clock,
  Database,
  Download,
  Hourglass,
  Inbox,
  Info,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import "./App.css";
import {
  createSession,
  createTask,
  deleteSession,
  deleteTask,
  exportBackup,
  getDesktopStatus,
  importBackupJson,
  loadAppData,
  promoteNextTask,
  reorderTask,
  runReminderScanNow,
  sendTestNotification,
  updateSession,
  updateTask,
} from "./lib/tauriClient";
import { notifyDueSession } from "./lib/notifications";
import {
  formatClock,
  formatRelativeCheck,
  isDue,
  dateTimeLocalToIso,
  toDateTimeLocalValue,
  toIsoAfterMinutes,
} from "./lib/time";
import type {
  AiSession,
  AiTask,
  AiTool,
  AppData,
  DesktopStatus,
  SessionStatus,
  TaskStatus,
} from "./types";

const toolLabels: Record<AiTool, string> = {
  codex: "Codex",
  claude: "Claude",
  chatgpt: "ChatGPT",
  other: "Other",
};

const sessionStatusLabels: Record<SessionStatus, string> = {
  idle: "空闲",
  running: "AI 执行中",
  waiting_review: "等我检查",
  needs_input: "需要补充",
  blocked: "阻塞",
  paused: "暂停",
  done: "完成",
};

const taskStatusLabels: Record<TaskStatus, string> = {
  todo: "待启动",
  queued: "排队",
  running: "执行中",
  waiting_review: "等我检查",
  needs_input: "需要补充",
  paused: "暂停",
  done: "完成",
};

const attentionStatuses: SessionStatus[] = [
  "waiting_review",
  "needs_input",
  "blocked",
];

type SessionDraft = {
  name: string;
  tool: AiTool;
  workspace: string;
  taskTitle: string;
  taskGoal: string;
  nextAction: string;
  checkInMinutes: string;
};

type SessionEditDraft = {
  name: string;
  tool: AiTool;
  workspace: string;
  status: SessionStatus;
  checkAt: string;
  notes: string;
  links: string;
};

type TaskEditDraft = {
  title: string;
  goal: string;
  status: TaskStatus;
  nextAction: string;
  notes: string;
  links: string;
};

const initialDraft: SessionDraft = {
  name: "",
  tool: "codex",
  workspace: "",
  taskTitle: "",
  taskGoal: "",
  nextAction: "",
  checkInMinutes: "15",
};

function App() {
  const [data, setData] = useState<AppData>({ sessions: [], tasks: [] });
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    null,
  );
  const [draft, setDraft] = useState<SessionDraft>(initialDraft);
  const [queuedTaskTitle, setQueuedTaskTitle] = useState("");
  const [queuedTaskGoal, setQueuedTaskGoal] = useState("");
  const [sessionEditDraft, setSessionEditDraft] =
    useState<SessionEditDraft | null>(null);
  const [taskEditDraft, setTaskEditDraft] = useState<TaskEditDraft | null>(
    null,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatus | null>(
    null,
  );
  const [notifiedSessionIds, setNotifiedSessionIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [now, setNow] = useState(() => new Date());
  const importInputRef = useRef<HTMLInputElement | null>(null);

  async function refreshData(nextSelectedSessionId?: string | null) {
    const nextData = await loadAppData();
    setData(nextData);

    if (nextSelectedSessionId !== undefined) {
      setSelectedSessionId(nextSelectedSessionId);
      return;
    }

    setSelectedSessionId((current) => {
      if (current && nextData.sessions.some((session) => session.id === current)) {
        return current;
      }

      return nextData.sessions[0]?.id ?? null;
    });
  }

  async function refreshDesktopStatus() {
    const status = await getDesktopStatus();
    setDesktopStatus(status);
  }

  useEffect(() => {
    refreshData()
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => setIsLoading(false));
    refreshDesktopStatus().catch(() => undefined);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      refreshData().catch(() => undefined);
      refreshDesktopStatus().catch(() => undefined);
    }, 5_000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const sessionTasks = useMemo(() => {
    const map = new Map<string, AiTask[]>();
    for (const task of data.tasks) {
      const tasks = map.get(task.sessionId) ?? [];
      tasks.push(task);
      map.set(task.sessionId, tasks);
    }

    for (const tasks of map.values()) {
      tasks.sort((a, b) => a.sortOrder - b.sortOrder);
    }

    return map;
  }, [data.tasks]);

  const sessionsByPriority = useMemo(
    () =>
      [...data.sessions].sort((a, b) => {
        const aTime = a.checkAt ? new Date(a.checkAt).getTime() : Infinity;
        const bTime = b.checkAt ? new Date(b.checkAt).getTime() : Infinity;
        return aTime - bTime;
      }),
    [data.sessions],
  );

  const dueSessions = sessionsByPriority.filter(
    (session) =>
      session.status !== "done" &&
      session.status !== "paused" &&
      (isDue(session.checkAt, now) || attentionStatuses.includes(session.status)),
  );

  const waitingSessions = sessionsByPriority.filter(
    (session) =>
      session.status === "running" &&
      Boolean(session.checkAt) &&
      !isDue(session.checkAt, now),
  );

  const selectedSession = data.sessions.find(
    (session) => session.id === selectedSessionId,
  );
  const selectedTasks = selectedSession
    ? sessionTasks.get(selectedSession.id) ?? []
    : [];
  const currentTask = selectedSession?.currentTaskId
    ? data.tasks.find((task) => task.id === selectedSession.currentTaskId)
    : null;
  const recommendedSession =
    dueSessions[0] ??
    data.sessions.find((session) => session.id === selectedSessionId) ??
    sessionsByPriority[0] ??
    null;
  const recommendedTask = recommendedSession?.currentTaskId
    ? data.tasks.find((task) => task.id === recommendedSession.currentTaskId)
    : null;

  useEffect(() => {
    if (!selectedSession) {
      setSessionEditDraft(null);
      return;
    }

    setSessionEditDraft({
      name: selectedSession.name,
      tool: selectedSession.tool,
      workspace: selectedSession.workspace,
      status: selectedSession.status,
      checkAt: toDateTimeLocalValue(selectedSession.checkAt),
      notes: selectedSession.notes,
      links: selectedSession.links.join("\n"),
    });
  }, [selectedSession?.id]);

  useEffect(() => {
    if (!currentTask) {
      setTaskEditDraft(null);
      return;
    }

    setTaskEditDraft({
      title: currentTask.title,
      goal: currentTask.goal,
      status: currentTask.status,
      nextAction: currentTask.nextAction,
      notes: currentTask.notes,
      links: currentTask.links.join("\n"),
    });
  }, [currentTask?.id]);

  useEffect(() => {
    const nextDue = dueSessions.filter(
      (session) => !notifiedSessionIds.has(session.id),
    );

    if (nextDue.length === 0) return;

    for (const session of nextDue) {
      notifyDueSession(session).catch(() => undefined);
    }

    setNotifiedSessionIds((previous) => {
      const next = new Set(previous);
      for (const session of nextDue) next.add(session.id);
      return next;
    });
  }, [dueSessions, notifiedSessionIds]);

  async function mutate(action: () => Promise<unknown>) {
    try {
      setError(null);
      setSuccessMessage(null);
      await action();
      await refreshData();
      await refreshDesktopStatus().catch(() => undefined);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function handleCreateSession(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draft.name.trim();
    const taskTitle = draft.taskTitle.trim();
    if (!name || !taskTitle) return;

    const checkInMinutes = Number(draft.checkInMinutes);
    const checkAt =
      Number.isFinite(checkInMinutes) && checkInMinutes > 0
        ? toIsoAfterMinutes(checkInMinutes)
        : null;

    try {
      setError(null);
      const session = await createSession({
        name,
        tool: draft.tool,
        workspace: draft.workspace.trim(),
        status: "running",
        checkAt,
        notes: "",
        links: [],
      });

      const task = await createTask({
        sessionId: session.id,
        title: taskTitle,
        goal: draft.taskGoal.trim(),
        status: "running",
        nextAction:
          draft.nextAction.trim() || "检查 AI 输出并决定是否继续等待",
        notes: "",
        links: [],
        sortOrder: 1,
      });

      await updateSession({
        ...session,
        currentTaskId: task.id,
      });

      setDraft(initialDraft);
      await refreshData(session.id);
      await refreshDesktopStatus().catch(() => undefined);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function setSessionStatus(session: AiSession, status: SessionStatus) {
    await mutate(() =>
      updateSession({
        ...session,
        status,
        checkAt:
          status === "waiting_review" || status === "needs_input"
            ? new Date().toISOString()
            : session.checkAt,
      }),
    );
  }

  async function snoozeSession(session: AiSession, minutes: number) {
    await mutate(() =>
      updateSession({
        ...session,
        status: "running",
        checkAt: toIsoAfterMinutes(minutes),
      }),
    );

    setNotifiedSessionIds((previous) => {
      const next = new Set(previous);
      next.delete(session.id);
      return next;
    });
  }

  async function completeCurrent(session: AiSession, task: AiTask | null) {
    await mutate(async () => {
      if (task) {
        await updateTask({
          ...task,
          status: "done",
        });
      }

      await updateSession({
        ...session,
        status: "done",
        checkAt: null,
      });
    });
  }

  async function restartCurrent(session: AiSession, task: AiTask | null) {
    const nextCheckAt = toIsoAfterMinutes(15);

    await mutate(async () => {
      if (task) {
        await updateTask({
          ...task,
          status: "running",
        });
      }

      await updateSession({
        ...session,
        status: "running",
        checkAt: nextCheckAt,
      });
    });

    setNotifiedSessionIds((previous) => {
      const next = new Set(previous);
      next.delete(session.id);
      return next;
    });
  }

  async function handleAddQueuedTask(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSession) return;

    const title = queuedTaskTitle.trim();
    if (!title) return;

    const maxSortOrder = selectedTasks.reduce(
      (max, task) => Math.max(max, task.sortOrder),
      0,
    );

    await mutate(async () => {
      await createTask({
        sessionId: selectedSession.id,
        title,
        goal: queuedTaskGoal.trim(),
        status: "queued",
        nextAction: "等待当前任务完成后推进",
        notes: "",
        links: [],
        sortOrder: maxSortOrder + 1,
      });
    });

    setQueuedTaskTitle("");
    setQueuedTaskGoal("");
  }

  async function handlePromoteNext(session: AiSession) {
    try {
      setError(null);
      const result = await promoteNextTask(session.id);
      if (result) {
        setData(result);
      } else {
        await refreshData(session.id);
      }
      await refreshDesktopStatus().catch(() => undefined);
      setSelectedSessionId(session.id);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function handleSaveSession(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSession || !sessionEditDraft) return;
    const nextCheckAt = dateTimeLocalToIso(sessionEditDraft.checkAt);

    await mutate(async () => {
      await updateSession({
        ...selectedSession,
        name: sessionEditDraft.name.trim() || selectedSession.name,
        tool: sessionEditDraft.tool,
        workspace: sessionEditDraft.workspace.trim(),
        status: sessionEditDraft.status,
        checkAt: nextCheckAt,
        notes: sessionEditDraft.notes.trim(),
        links: parseLinks(sessionEditDraft.links),
      });
    });

    if (
      sessionEditDraft.status === "running" &&
      nextCheckAt &&
      new Date(nextCheckAt).getTime() > Date.now()
    ) {
      setNotifiedSessionIds((previous) => {
        const next = new Set(previous);
        next.delete(selectedSession.id);
        return next;
      });
    }
  }

  async function handleSaveCurrentTask(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentTask || !taskEditDraft) return;

    await mutate(async () => {
      await updateTask({
        ...currentTask,
        title: taskEditDraft.title.trim() || currentTask.title,
        goal: taskEditDraft.goal.trim(),
        status: taskEditDraft.status,
        nextAction: taskEditDraft.nextAction.trim(),
        notes: taskEditDraft.notes.trim(),
        links: parseLinks(taskEditDraft.links),
      });
    });
  }

  async function handleDeleteTask(task: AiTask) {
    await mutate(async () => {
      await deleteTask(task.id);
    });
  }

  async function handleReorderTask(task: AiTask, direction: "up" | "down") {
    try {
      setError(null);
      setSuccessMessage(null);
      const result = await reorderTask(task.id, direction);
      setData(result);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function handleExportBackup() {
    try {
      setError(null);
      const result = await exportBackup();

      if (!result.filePath) {
        downloadJsonBackup(result.data);
      }

      setSuccessMessage(
        result.filePath
          ? `备份已导出：${result.filePath}`
          : "备份 JSON 已生成",
      );
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function handleImportBackup(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    try {
      setError(null);
      setSuccessMessage(null);
      const result = await importBackupJson(await file.text());
      await refreshData();
      await refreshDesktopStatus().catch(() => undefined);
      setSuccessMessage(
        `已导入 ${result.sessions} 个会话、${result.tasks} 个任务${
          result.backupPath ? `；导入前备份：${result.backupPath}` : ""
        }`,
      );
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function handleTestNotification() {
    try {
      setError(null);
      setSuccessMessage(null);
      await sendTestNotification();
      setSuccessMessage("测试通知已发送");
      await refreshDesktopStatus();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function handleRunReminderScan() {
    try {
      setError(null);
      setSuccessMessage(null);
      const result = await runReminderScanNow();
      await refreshData();
      await refreshDesktopStatus();
      setSuccessMessage(
        `提醒扫描完成：发送 ${result.notified} 条通知，检查时间 ${formatClock(result.checkedAt)}`,
      );
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">AI Task Control Console</p>
          <h1>只处理到点需要你看的 AI 会话</h1>
        </div>
        <div className="topbar-actions">
          <input
            ref={importInputRef}
            className="visually-hidden"
            type="file"
            accept="application/json,.json"
            onChange={handleImportBackup}
          />
          <button
            className="icon-button"
            title="导入备份"
            type="button"
            onClick={() => importInputRef.current?.click()}
          >
            <Upload size={18} />
          </button>
          <button
            className="icon-button"
            title="导出备份"
            type="button"
            onClick={handleExportBackup}
          >
            <Download size={18} />
          </button>
          <button
            className="icon-button"
            title="刷新"
            type="button"
            onClick={() => mutate(async () => refreshData())}
          >
            <RefreshCw size={18} />
          </button>
        </div>
      </header>

      {error ? (
        <div className="error-banner">
          <AlertCircle size={18} />
          <span>{error}</span>
        </div>
      ) : null}

      {successMessage ? (
        <div className="success-banner">
          <Check size={18} />
          <span>{successMessage}</span>
        </div>
      ) : null}

      <section className="dashboard-grid" aria-busy={isLoading}>
        <section className="focus-panel">
          <div className="section-title">
            <Play size={18} />
            <h2>我现在只做</h2>
          </div>
          {recommendedSession ? (
            <button
              className="focus-target"
              type="button"
              onClick={() => setSelectedSessionId(recommendedSession.id)}
            >
              <span className="tool-chip">
                {toolLabels[recommendedSession.tool]}
              </span>
              <strong>{recommendedSession.name}</strong>
              <span>{recommendedTask?.nextAction ?? "检查会话状态"}</span>
              <small>
                {sessionStatusLabels[recommendedSession.status]} ·{" "}
                {formatRelativeCheck(recommendedSession.checkAt, now)}
              </small>
            </button>
          ) : (
            <div className="empty-state">还没有会话，先登记一个正在跑的 AI 任务。</div>
          )}
        </section>

        <section>
          <div className="section-title">
            <Clock size={18} />
            <h2>到点该看</h2>
          </div>
          <div className="session-list">
            {dueSessions.length === 0 ? (
              <div className="empty-state">现在没有需要检查的会话。</div>
            ) : (
              dueSessions.map((session) => (
                <SessionListItem
                  key={session.id}
                  session={session}
                  active={session.id === selectedSessionId}
                  now={now}
                  onSelect={() => setSelectedSessionId(session.id)}
                />
              ))
            )}
          </div>
        </section>

        <section>
          <div className="section-title">
            <Hourglass size={18} />
            <h2>等待中</h2>
          </div>
          <div className="session-list">
            {waitingSessions.length === 0 ? (
              <div className="empty-state">没有正在等待检查时间的会话。</div>
            ) : (
              waitingSessions.map((session) => (
                <SessionListItem
                  key={session.id}
                  session={session}
                  active={session.id === selectedSessionId}
                  now={now}
                  onSelect={() => setSelectedSessionId(session.id)}
                />
              ))
            )}
          </div>
        </section>
      </section>

      <section className="diagnostics-panel">
        <div className="section-title">
          <Info size={18} />
          <h2>桌面状态</h2>
        </div>
        {desktopStatus ? (
          <>
            <div className="diagnostics-grid">
              <Metric
                label="运行模式"
                value={desktopStatus.runtime === "tauri" ? "桌面 App" : "浏览器预览"}
              />
              <Metric
                label="Schema"
                value={`v${desktopStatus.schemaVersion}`}
              />
              <Metric
                label="数据"
                value={`${desktopStatus.sessions} 会话 / ${desktopStatus.tasks} 任务`}
              />
              <Metric
                label="提醒"
                value={`${desktopStatus.dueSessions} 到点 / ${desktopStatus.waitingSessions} 等待`}
              />
            </div>
            <div className="diagnostics-paths">
              <span>
                <Database size={14} />
                {desktopStatus.databasePath ?? "浏览器本地存储"}
              </span>
              <span>{desktopStatus.backupDir ?? "浏览器下载目录"}</span>
            </div>
            <div className="action-row">
              <button type="button" onClick={handleTestNotification}>
                <Clock size={16} />
                测试通知
              </button>
              <button type="button" onClick={handleRunReminderScan}>
                <RefreshCw size={16} />
                立即扫描
              </button>
              <button
                type="button"
                onClick={() => mutate(async () => refreshDesktopStatus())}
              >
                <Info size={16} />
                更新状态
              </button>
            </div>
          </>
        ) : (
          <div className="empty-state">正在读取桌面运行状态。</div>
        )}
      </section>

      <section className="workspace-grid">
        <section className="create-panel">
          <div className="section-title">
            <Plus size={18} />
            <h2>登记 AI 会话</h2>
          </div>
          <form className="stack-form" onSubmit={handleCreateSession}>
            <label>
              会话名称
              <input
                value={draft.name}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    name: event.target.value,
                  }))
                }
                placeholder="例如 LifeOS 前端重构"
              />
            </label>
            <div className="form-row">
              <label>
                AI 工具
                <select
                  value={draft.tool}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      tool: event.target.value as AiTool,
                    }))
                  }
                >
                  {Object.entries(toolLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                检查时间
                <select
                  value={draft.checkInMinutes}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      checkInMinutes: event.target.value,
                    }))
                  }
                >
                  <option value="10">10 分钟后</option>
                  <option value="15">15 分钟后</option>
                  <option value="30">30 分钟后</option>
                  <option value="60">1 小时后</option>
                  <option value="0">暂不提醒</option>
                </select>
              </label>
            </div>
            <label>
              项目或工作区
              <input
                value={draft.workspace}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    workspace: event.target.value,
                  }))
                }
                placeholder="例如 /Users/.../Demo"
              />
            </label>
            <label>
              当前任务
              <input
                value={draft.taskTitle}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    taskTitle: event.target.value,
                  }))
                }
                placeholder="例如 修复任务列表状态流转"
              />
            </label>
            <label>
              目标
              <textarea
                value={draft.taskGoal}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    taskGoal: event.target.value,
                  }))
                }
                placeholder="这次交给 AI 要完成什么"
              />
            </label>
            <label>
              我下一步要做什么
              <input
                value={draft.nextAction}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    nextAction: event.target.value,
                  }))
                }
                placeholder="例如 检查输出并决定是否继续"
              />
            </label>
            <button className="primary-button" type="submit">
              <Plus size={17} />
              创建会话
            </button>
          </form>
        </section>

        <section className="detail-panel">
          <div className="section-title">
            <Inbox size={18} />
            <h2>会话详情</h2>
          </div>

          {selectedSession ? (
            <div className="detail-content">
              <div className="detail-header">
                <div>
                  <span className="tool-chip">
                    {toolLabels[selectedSession.tool]}
                  </span>
                  <h3>{selectedSession.name}</h3>
                  <p>{selectedSession.workspace || "未填写工作区"}</p>
                </div>
                <button
                  className="icon-button danger"
                  title="删除会话"
                  type="button"
                  onClick={() =>
                    mutate(async () => {
                      await deleteSession(selectedSession.id);
                      await refreshData(null);
                    })
                  }
                >
                  <Trash2 size={17} />
                </button>
              </div>

              <div className="status-grid">
                <Metric
                  label="状态"
                  value={sessionStatusLabels[selectedSession.status]}
                />
                <Metric
                  label="检查时间"
                  value={formatClock(selectedSession.checkAt)}
                />
                <Metric
                  label="队列"
                  value={`${selectedTasks.filter((task) => task.status === "queued").length} 个后续任务`}
                />
              </div>

              <div className="action-row">
                <button
                  type="button"
                  onClick={() => setSessionStatus(selectedSession, "waiting_review")}
                >
                  <Clock size={16} />
                  等我检查
                </button>
                <button
                  type="button"
                  onClick={() => snoozeSession(selectedSession, 5)}
                >
                  <Hourglass size={16} />
                  5 分钟
                </button>
                <button
                  type="button"
                  onClick={() => snoozeSession(selectedSession, 10)}
                >
                  <Hourglass size={16} />
                  10 分钟
                </button>
                <button
                  type="button"
                  onClick={() => snoozeSession(selectedSession, 15)}
                >
                  <Hourglass size={16} />
                  15 分钟
                </button>
                <button
                  type="button"
                  onClick={() => snoozeSession(selectedSession, 30)}
                >
                  <Hourglass size={16} />
                  30 分钟
                </button>
                <button
                  type="button"
                  onClick={() => setSessionStatus(selectedSession, "needs_input")}
                >
                  <AlertCircle size={16} />
                  需要补充
                </button>
                <button
                  type="button"
                  onClick={() => setSessionStatus(selectedSession, "paused")}
                >
                  <Pause size={16} />
                  暂停
                </button>
                <button
                  type="button"
                  onClick={() =>
                    restartCurrent(selectedSession, currentTask ?? null)
                  }
                >
                  <Play size={16} />
                  重新启动
                </button>
                <button
                  type="button"
                  onClick={() => completeCurrent(selectedSession, currentTask ?? null)}
                >
                  <Check size={16} />
                  完成
                </button>
              </div>

              {sessionEditDraft ? (
                <form className="edit-form" onSubmit={handleSaveSession}>
                  <div className="inline-heading">
                    <h3>会话编辑</h3>
                    <button type="submit">
                      <Check size={16} />
                      保存会话
                    </button>
                  </div>
                  <div className="form-row">
                    <label>
                      会话名称
                      <input
                        value={sessionEditDraft.name}
                        onChange={(event) =>
                          setSessionEditDraft((current) =>
                            current
                              ? { ...current, name: event.target.value }
                              : current,
                          )
                        }
                      />
                    </label>
                    <label>
                      AI 工具
                      <select
                        value={sessionEditDraft.tool}
                        onChange={(event) =>
                          setSessionEditDraft((current) =>
                            current
                              ? {
                                  ...current,
                                  tool: event.target.value as AiTool,
                                }
                              : current,
                          )
                        }
                      >
                        {Object.entries(toolLabels).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      状态
                      <select
                        value={sessionEditDraft.status}
                        onChange={(event) =>
                          setSessionEditDraft((current) =>
                            current
                              ? {
                                  ...current,
                                  status: event.target.value as SessionStatus,
                                }
                              : current,
                          )
                        }
                      >
                        {Object.entries(sessionStatusLabels).map(
                          ([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                  </div>
                  <div className="form-row">
                    <label>
                      工作区
                      <input
                        value={sessionEditDraft.workspace}
                        onChange={(event) =>
                          setSessionEditDraft((current) =>
                            current
                              ? { ...current, workspace: event.target.value }
                              : current,
                          )
                        }
                      />
                    </label>
                    <label>
                      检查时间
                      <input
                        type="datetime-local"
                        value={sessionEditDraft.checkAt}
                        onChange={(event) =>
                          setSessionEditDraft((current) =>
                            current
                              ? { ...current, checkAt: event.target.value }
                              : current,
                          )
                        }
                      />
                    </label>
                  </div>
                  <label>
                    备注
                    <textarea
                      value={sessionEditDraft.notes}
                      onChange={(event) =>
                        setSessionEditDraft((current) =>
                          current
                            ? { ...current, notes: event.target.value }
                            : current,
                        )
                      }
                    />
                  </label>
                  <label>
                    链接或文件
                    <textarea
                      value={sessionEditDraft.links}
                      onChange={(event) =>
                        setSessionEditDraft((current) =>
                          current
                            ? { ...current, links: event.target.value }
                            : current,
                        )
                      }
                      placeholder="每行一个链接或文件路径"
                    />
                  </label>
                </form>
              ) : null}

              <section className="task-section">
                <h3>当前任务</h3>
                {currentTask && taskEditDraft ? (
                  <form className="edit-form" onSubmit={handleSaveCurrentTask}>
                    <TaskRow
                      task={currentTask}
                      featured
                      onDelete={() => handleDeleteTask(currentTask)}
                    />
                    <div className="form-row">
                      <label>
                        任务标题
                        <input
                          value={taskEditDraft.title}
                          onChange={(event) =>
                            setTaskEditDraft((current) =>
                              current
                                ? { ...current, title: event.target.value }
                                : current,
                            )
                          }
                        />
                      </label>
                      <label>
                        状态
                        <select
                          value={taskEditDraft.status}
                          onChange={(event) =>
                            setTaskEditDraft((current) =>
                              current
                                ? {
                                    ...current,
                                    status: event.target.value as TaskStatus,
                                  }
                                : current,
                            )
                          }
                        >
                          {Object.entries(taskStatusLabels).map(
                            ([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                    </div>
                    <label>
                      目标
                      <textarea
                        value={taskEditDraft.goal}
                        onChange={(event) =>
                          setTaskEditDraft((current) =>
                            current
                              ? { ...current, goal: event.target.value }
                              : current,
                          )
                        }
                      />
                    </label>
                    <label>
                      下一步动作
                      <input
                        value={taskEditDraft.nextAction}
                        onChange={(event) =>
                          setTaskEditDraft((current) =>
                            current
                              ? { ...current, nextAction: event.target.value }
                              : current,
                          )
                        }
                      />
                    </label>
                    <label>
                      备注
                      <textarea
                        value={taskEditDraft.notes}
                        onChange={(event) =>
                          setTaskEditDraft((current) =>
                            current
                              ? { ...current, notes: event.target.value }
                              : current,
                          )
                        }
                      />
                    </label>
                    <label>
                      链接或文件
                      <textarea
                        value={taskEditDraft.links}
                        onChange={(event) =>
                          setTaskEditDraft((current) =>
                            current
                              ? { ...current, links: event.target.value }
                              : current,
                          )
                        }
                        placeholder="每行一个链接或文件路径"
                      />
                    </label>
                    <button type="submit">
                      <Check size={16} />
                      保存当前任务
                    </button>
                  </form>
                ) : (
                  <div className="empty-state">当前会话没有正在执行的任务。</div>
                )}
              </section>

              <section className="task-section">
                <div className="inline-heading">
                  <h3>后续任务队列</h3>
                  <button
                    type="button"
                    onClick={() => handlePromoteNext(selectedSession)}
                  >
                    <ChevronRight size={16} />
                    推进下一个
                  </button>
                </div>
                <div className="task-list">
                  {selectedTasks.filter((task) => task.id !== currentTask?.id)
                    .length === 0 ? (
                    <div className="empty-state">还没有后续任务。</div>
                  ) : (
                    selectedTasks
                      .filter((task) => task.id !== currentTask?.id)
                      .map((task) => (
                        <TaskRow
                          key={task.id}
                          task={task}
                          onMoveUp={() => handleReorderTask(task, "up")}
                          onMoveDown={() => handleReorderTask(task, "down")}
                          onDelete={() => handleDeleteTask(task)}
                        />
                      ))
                  )}
                </div>
                <form className="queue-form" onSubmit={handleAddQueuedTask}>
                  <input
                    value={queuedTaskTitle}
                    onChange={(event) => setQueuedTaskTitle(event.target.value)}
                    placeholder="添加后续任务"
                  />
                  <input
                    value={queuedTaskGoal}
                    onChange={(event) => setQueuedTaskGoal(event.target.value)}
                    placeholder="目标，可选"
                  />
                  <button type="submit">
                    <Plus size={16} />
                    添加
                  </button>
                </form>
              </section>
            </div>
          ) : (
            <div className="empty-state tall">
              选择一个会话查看详情，或先创建一个新的 AI 会话。
            </div>
          )}
        </section>
      </section>
    </main>
  );
}

type SessionListItemProps = {
  session: AiSession;
  active: boolean;
  now: Date;
  onSelect: () => void;
};

function SessionListItem({
  session,
  active,
  now,
  onSelect,
}: SessionListItemProps) {
  const needsAttention =
    attentionStatuses.includes(session.status) || isDue(session.checkAt, now);

  return (
    <button
      className={`session-item ${active ? "active" : ""}`}
      type="button"
      onClick={onSelect}
    >
      <span className={`status-dot ${needsAttention ? "hot" : ""}`} />
      <span>
        <strong>{session.name}</strong>
        <small>
          {toolLabels[session.tool]} · {sessionStatusLabels[session.status]}
        </small>
      </span>
      <em>{formatRelativeCheck(session.checkAt, now)}</em>
    </button>
  );
}

type MetricProps = {
  label: string;
  value: string;
};

function Metric({ label, value }: MetricProps) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

type TaskRowProps = {
  task: AiTask;
  featured?: boolean;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onDelete?: () => void;
};

function TaskRow({
  task,
  featured = false,
  onMoveUp,
  onMoveDown,
  onDelete,
}: TaskRowProps) {
  return (
    <div className={`task-row ${featured ? "featured" : ""}`}>
      <div>
        <strong>{task.title}</strong>
        <p>{task.goal || task.nextAction || "暂无目标"}</p>
      </div>
      <span>{taskStatusLabels[task.status]}</span>
      <div className="task-actions">
        {onMoveUp ? (
          <button type="button" title="上移" onClick={onMoveUp}>
            <ArrowUp size={15} />
          </button>
        ) : null}
        {onMoveDown ? (
          <button type="button" title="下移" onClick={onMoveDown}>
            <ArrowDown size={15} />
          </button>
        ) : null}
        {onDelete ? (
          <button type="button" title="删除任务" onClick={onDelete}>
            <Trash2 size={15} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function parseLinks(value: string) {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function downloadJsonBackup(data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `ai-task-control-console-backup-${new Date()
    .toISOString()
    .replace(/[:.]/g, "-")}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

export default App;
