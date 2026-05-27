CREATE INDEX IF NOT EXISTS idx_sessions_due_notifications
ON sessions(status, check_at, last_notified_at);
