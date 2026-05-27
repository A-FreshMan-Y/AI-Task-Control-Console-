const MINUTE = 60 * 1000;

export function addMinutes(date: Date, minutes: number) {
  return new Date(date.getTime() + minutes * MINUTE);
}

export function formatClock(value: string | null) {
  if (!value) return "未设置";

  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function formatRelativeCheck(value: string | null, now = new Date()) {
  if (!value) return "未设置检查时间";

  const target = new Date(value).getTime();
  const diff = target - now.getTime();
  const minutes = Math.round(Math.abs(diff) / MINUTE);

  if (Math.abs(diff) < MINUTE) return "刚刚到点";
  if (diff < 0) return `已超过 ${minutes} 分钟`;
  return `${minutes} 分钟后再看`;
}

export function isDue(value: string | null, now = new Date()) {
  return Boolean(value && new Date(value).getTime() <= now.getTime());
}

export function toIsoAfterMinutes(minutes: number) {
  return addMinutes(new Date(), minutes).toISOString();
}

export function toDateTimeLocalValue(value: string | null) {
  if (!value) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const localTime = date.getTime() - date.getTimezoneOffset() * MINUTE;
  return new Date(localTime).toISOString().slice(0, 16);
}

export function dateTimeLocalToIso(value: string) {
  if (!value.trim()) return null;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  return date.toISOString();
}
