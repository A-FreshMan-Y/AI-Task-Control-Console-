import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type { AiSession } from "../types";

async function ensureNotificationPermission() {
  try {
    if (await isPermissionGranted()) return true;
    return (await requestPermission()) === "granted";
  } catch {
    if (!("Notification" in window)) return false;
    if (Notification.permission === "granted") return true;
    if (Notification.permission === "default") {
      return (await Notification.requestPermission()) === "granted";
    }
    return false;
  }
}

export async function notifyDueSession(session: AiSession) {
  const granted = await ensureNotificationPermission();

  if (!granted) return;

  const title = "到点该看";
  const body = `${session.name} 需要检查下一步`;

  try {
    sendNotification({ title, body });
  } catch {
    new Notification(title, { body });
  }
}
