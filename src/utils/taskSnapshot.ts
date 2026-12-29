import { ZentaoClient } from "../zentaoClient.js";

/**
 * Editable task fields a status change must not alter. Fields the transition
 * itself owns (status, consumed, left, real dates) are left out on purpose.
 */
const PRESERVED_FIELDS = [
  "name", "type", "pri", "estimate", "desc", "story", "module", "parent",
  "estStarted", "deadline", "assignedTo", "mailto",
] as const;

const NUMERIC_FIELDS = new Set<string>(["pri", "estimate", "story", "module", "parent"]);
const DATE_FIELDS = new Set<string>(["estStarted", "deadline"]);

export type TaskSnapshot = Record<string, any>;

/** Account of a user given either as an account string or a user object. */
export function accountOf(user: any): string {
  return String((user && typeof user === "object" ? user.account : user) ?? "").trim();
}

/** Convert a raw field to the shape the edit API accepts; undefined when empty. */
function normalizeField(field: string, value: any): any {
  if (value === undefined || value === null) return undefined;
  if (NUMERIC_FIELDS.has(field)) {
    const raw = typeof value === "object" ? value.id : value;
    return Number(raw) > 0 ? Number(raw) : undefined;
  }
  if (DATE_FIELDS.has(field)) {
    const date = String(value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && date !== "0000-00-00" ? date : undefined;
  }
  if (field === "assignedTo") return accountOf(value) || undefined;
  if (field === "mailto") {
    const list = Array.isArray(value)
      ? value
      : typeof value === "object" ? Object.values(value) : String(value).split(",");
    const accounts = list.map(accountOf).filter(Boolean);
    return accounts.length ? accounts : undefined;
  }
  return String(value) || undefined;
}

/** Capture every non-empty preserved field of a raw task. */
export function snapshotTask(task: any): TaskSnapshot {
  const snapshot: TaskSnapshot = {};
  for (const field of PRESERVED_FIELDS) {
    const value = normalizeField(field, task?.[field]);
    if (value !== undefined) snapshot[field] = value;
  }
  return snapshot;
}

/** Fields of `expected` that are missing or different in the current task. */
export function changedFields(expected: TaskSnapshot, task: any): TaskSnapshot {
  const current = snapshotTask(task);
  return Object.fromEntries(
    Object.entries(expected).filter(
      ([field, value]) => JSON.stringify(current[field]) !== JSON.stringify(value)
    )
  );
}

/**
 * Re-read a task after a status change and write back any field it altered.
 * Never throws: the status change has already happened, so a problem here is
 * returned as a note instead of making the whole action look failed.
 */
export async function restoreTaskFields(
  client: ZentaoClient,
  taskId: string | number,
  expected: TaskSnapshot,
  fallback: any
): Promise<{ task: any; note: string }> {
  let task = fallback;
  let lost: TaskSnapshot = {};
  try {
    client.clearCache();
    task = await client.getTaskDetails(taskId);
    lost = changedFields(expected, task);
    if (Object.keys(lost).length === 0) return { task, note: "" };

    await client.updateTask(taskId, lost);
    client.clearCache();
    task = await client.getTaskDetails(taskId);
    const remaining = Object.keys(changedFields(expected, task));
    if (remaining.length > 0) {
      return { task, note: `⚠️ Fields changed by ZenTao and NOT restored: ${remaining.join(", ")}` };
    }
    return { task, note: `Restored fields cleared by ZenTao: ${Object.keys(lost).join(", ")}` };
  } catch (error: any) {
    const fields = Object.keys(lost).join(", ") || "unknown";
    return {
      task,
      note: `⚠️ Status was updated, but preserving the task's other fields failed (affected: ${fields}): ${error?.message ?? error}`,
    };
  }
}
