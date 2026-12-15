/** Aplica los eventos del chat a la lista de mensajes. Puro: sin red ni React (lo usa useChat). */
import type { ApprovalPart, StreamEvent, ToolPart, UiMessage, UiPart } from "../../../shared/protocol";

const notice = (text: string): UiMessage => ({ id: crypto.randomUUID(), role: "assistant", createdAt: Date.now(), parts: [{ type: "notice", tone: "error", text }] });

/** Sobre el último mensaje del asistente: el que se está escribiendo. */
function onLast(ms: UiMessage[], fn: (parts: UiPart[]) => UiPart[]): UiMessage[] {
  const i = ms.length - 1;
  if (i < 0 || ms[i].role !== "assistant") return ms;
  const copy = ms.slice();
  copy[i] = { ...ms[i], parts: fn(ms[i].parts ?? []) };
  return copy;
}

const hasId = (p: UiPart, id: string): p is ToolPart | ApprovalPart => (p.type === "tool" || p.type === "approval") && p.id === id;

export function applyEvent(ms: UiMessage[], e: StreamEvent): UiMessage[] {
  switch (e.type) {
    case "snapshot":
      return e.messages;
    case "message":
      return [...ms, e.message];
    case "text":
      return onLast(ms, (parts) => {
        const last = parts[parts.length - 1];
        return last?.type === "text" ? [...parts.slice(0, -1), { ...last, text: last.text + e.delta }] : [...parts, { type: "text", text: e.delta }];
      });
    case "part":
      return onLast(ms, (parts) => [...parts, e.part]);
    case "part-update":
      // Una aprobación puede estar en un mensaje anterior: se busca en todos.
      return ms.map((m) => (m.parts?.some((p) => hasId(p, e.id)) ? { ...m, parts: m.parts.map((p) => (hasId(p, e.id) ? ({ ...p, ...e.patch } as UiPart) : p)) } : m));
    case "error":
      return [...ms, notice(e.message)];
    default:
      return ms;
  }
}
