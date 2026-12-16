/**
 * Qué eventos del calendario son REUNIONES DE TRABAJO de la persona. No todo evento lo es (pausas activas,
 * charlas, avisos): solo cuenta lo que la persona confirmó. Lo no clasificado se pregunta, nunca se asume.
 * Guardado local sin secretos: ~/.linky/calendar.json (coincidencia por texto del título, sin mayúsculas/tildes).
 */
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { withLock } from "../storage/fileLock.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";

export type MeetingRules = { version: 1; meetings: string[]; ignore: string[] };

const rulesPath = (dataDir?: string) => path.join(linkyDataDir(dataDir), "calendar.json");

export function normalizeTitle(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export async function loadMeetingRules(dataDir?: string): Promise<MeetingRules> {
  const r = await readJsonFileOr<Partial<MeetingRules>>(rulesPath(dataDir), {});
  return { version: 1, meetings: r.meetings ?? [], ignore: r.ignore ?? [] };
}

export async function addMeetingRule(kind: "meetings" | "ignore", title: string, dataDir?: string): Promise<MeetingRules> {
  const pattern = normalizeTitle(title);
  if (pattern.length < 3) throw new Error("--title demasiado corto (mínimo 3 letras).");
  return withLock(rulesPath(dataDir), async () => {
    const rules = await loadMeetingRules(dataDir);
    const other = kind === "meetings" ? "ignore" : "meetings";
    rules[other] = rules[other].filter((p) => p !== pattern);
    if (!rules[kind].includes(pattern)) rules[kind].push(pattern);
    await writePrivateJson(rulesPath(dataDir), rules);
    return rules;
  });
}

/** true = reunión confirmada, false = ignorada, null = sin confirmar (preguntar). */
export function classifyEvent(title: string, rules: MeetingRules): boolean | null {
  const t = normalizeTitle(title);
  if (rules.ignore.some((p) => t.includes(p))) return false;
  if (rules.meetings.some((p) => t.includes(p))) return true;
  return null;
}
