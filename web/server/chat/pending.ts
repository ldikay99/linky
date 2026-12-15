/**
 * Permisos pendientes en el historial del modelo. Una escritura que espera el permiso deja una llamada sin resultado, y
 * ningún proveedor acepta seguir así: si la persona escribe otra cosa, esa llamada recibe «sigue pendiente» y la
 * conversación continúa. Lo que la persona decida después llega como un aviso de la interfaz.
 */
import type { StoredHistory } from "../store/db.js";

type Part = { type?: string; toolCallId?: string; toolName?: string };
type Msg = { role: string; content: unknown };

const parts = (m: Msg | undefined): Part[] => (Array.isArray(m?.content) ? (m.content as Part[]) : []);

export const WAITING = "PENDIENTE: la persona todavía no decide este permiso. Nada se ha escrito.";

/** ¿Esta llamada ya tiene un resultado en el historial? */
export const answered = (history: StoredHistory, toolCallId: string) => (history.messages as Msg[]).some((m) => m.role === "tool" && parts(m).some((p) => p.toolCallId === toolCallId));

/** Da un resultado a cada llamada que no lo tiene, justo después de su mensaje (también arregla historiales cortados). */
export function fillMissingResults(history: StoredHistory): void {
  const msgs = history.messages as Msg[];
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].role !== "assistant") continue;
    const calls = parts(msgs[i]).filter((p) => p.type === "tool-call" && p.toolCallId);
    if (!calls.length) continue;
    let end = i + 1;
    const done = new Set<string>();
    for (; msgs[end]?.role === "tool"; end++) for (const p of parts(msgs[end])) done.add(String(p.toolCallId));
    const missing = calls.filter((c) => !done.has(c.toolCallId!));
    if (!missing.length) continue;
    msgs.splice(end, 0, { role: "tool", content: missing.map((c) => ({ type: "tool-result", toolCallId: c.toolCallId, toolName: c.toolName, output: { type: "text", value: WAITING } })) });
    if ((history.summarizedUpTo ?? 0) >= end) history.summarizedUpTo!++;
  }
}
