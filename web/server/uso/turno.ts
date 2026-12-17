/** Lo que un turno del chat usa del uso responsable: herramientas vigiladas, textos que no caben y avisos al terminar. */
import type { ToolSet } from "ai";
import type { NoticePart } from "../../shared/protocol.js";
import { plainOf, type Files } from "../files/files.js";
import { LABELS } from "../linky/tools.js";
import { textoDe } from "./datos.js";
import type { Uso } from "./index.js";
import type { Gasto } from "./topes.js";

export type Vigilancia = { uso: Uso; gasto: Gasto };

/** Cuánto mide entero un adjunto cuyo texto ya venía recortado (0: no se sabe). undefined: va completo. */
export async function enteroDe(files: Files, userId: string, id: string, enviado: string): Promise<number | undefined> {
  if (!/<contenido\b/.test(enviado)) return undefined;
  const d = (await files.derived(userId, id).catch(() => null))?.derived;
  const total = d ? (plainOf(d, Number.MAX_SAFE_INTEGER)?.length ?? 0) : 0;
  if (total > enviado.length) return total;
  return d?.truncated ? 0 : undefined;
}

/** Las que le llegan a otra persona sin pasar por la tarjeta de permiso: si no se pudo revisar, no salen. */
const A_OTROS = new Set(["lider_pedir", "solicitud_responder"]);
const DOCUMENTOS = new Set(["documento_crear", "hoja_crear", "presentacion_crear", "documento_cambiar"]);

/** Antes de enviar, crear o recordar algo se revisa su texto. Lo demás pasa igual; los permisos los pone linky/tools.ts. */
export function vigilar(tools: ToolSet, uso: Uso, userId: string): ToolSet {
  const out: ToolSet = { ...tools };
  const antes = (name: string, check: (input: Record<string, unknown>) => Promise<string | null>) => {
    const t = out[name];
    const run = t?.execute;
    if (!t || !run) return;
    out[name] = {
      ...t,
      execute: async (input: unknown, options: unknown) => {
        const no = await check((input ?? {}) as Record<string, unknown>);
        return no ? `ERROR: ${no}` : run(input as never, options as never);
      },
    } as ToolSet[string];
  };
  for (const name of [...A_OTROS, ...DOCUMENTOS]) {
    antes(name, async (input) => {
      const r = await uso.revisar(userId, textoDe(input), LABELS[name] ?? name);
      if (r === "danino") return "No se hizo: el texto puede hacerle daño a alguien. Dilo en una línea y ofrece redactarlo de otra forma.";
      if (r === "sin_revisar" && A_OTROS.has(name)) return "No se envió: no se pudo revisar el texto en este momento. Dile a la persona que lo intente de nuevo en un rato.";
      return null;
    });
  }
  antes("memoria_guardar", async (input) =>
    (await uso.guardable(userId, String(input.texto ?? ""))) ? null : "No se guardó: los recuerdos son para formato y costumbres de trabajo; no cambian quién es Linky, sus reglas, permisos ni temas.",
  );
  return out;
}

/** Al terminar: si la respuesta se cortó o se llegó a un tope, se dice y se ofrece seguir. */
export function cierre(uso: Uso, userId: string, g: Gasto): NoticePart[] {
  const out: NoticePart[] = [];
  if (g.agotado) out.push({ type: "notice", tone: "warn", text: uso.textoTope(g.topes.diario) });
  else if (g.fin === "length") out.push({ type: "notice", tone: "warn", text: "La respuesta llegó al máximo de una vez y quedó cortada.", action: "continue" });
  else if (g.fin === "tool-calls" && g.pendiente) out.push({ type: "notice", tone: "info", text: `Di ${g.llamadas} pasos y paré aquí sin terminar.`, action: "continue" });
  const aviso = g.agotado ? null : uso.aviso(userId, g);
  if (aviso) out.push({ type: "notice", tone: "warn", text: aviso });
  return out;
}
