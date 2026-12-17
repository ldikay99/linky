/** Lo que un turno del chat usa del uso responsable: herramientas vigiladas, textos que no caben y avisos al terminar. */
import type { ToolSet } from "ai";
import type { NoticePart } from "../../shared/protocol.js";
import { SI_ES_ERROR } from "../../shared/uso.js";
import { DOCUMENT_TOOLS } from "../documents/index.js";
import { plainOf, type Files } from "../files/files.js";
import { LABELS } from "../linky/tools.js";
import type { StoredHistory } from "../store/db.js";
import { avisoSinLeer, type Lecturas } from "./datos.js";
import { textoDe } from "./legible.js";
import type { Uso } from "./index.js";
import type { Gasto } from "./topes.js";

export type Vigilancia = { uso: Uso; gasto: Gasto; lecturas: Lecturas };

/** Cuánto mide entero un adjunto cuyo texto ya venía recortado (0: no se sabe). undefined: va completo. */
export async function enteroDe(files: Files, userId: string, a: { id: string; mediaType: string }, enviado: string): Promise<number | undefined> {
  if (/^(image|audio|video)\//.test(a.mediaType) || !enviado.includes("\n<")) return undefined;
  if (a.mediaType === "application/pdf") {
    const pages = (await files.pdf(userId, a.id).catch(() => null))?.pages ?? [];
    const total = pages.reduce((n, p) => n + p.text.length, 0);
    return total > enviado.length ? total : undefined;
  }
  // Una hoja corta va entera con otro formato: su largo no se compara.
  if (enviado.includes("\n<contenido completo>")) return undefined;
  const d = (await files.derived(userId, a.id).catch(() => null))?.derived;
  const total = d ? (plainOf(d, Number.MAX_SAFE_INTEGER)?.length ?? 0) : 0;
  if (total > enviado.length) return total;
  return d?.truncated ? 0 : undefined;
}

/** Las que le llegan a otra persona sin pasar por la tarjeta de permiso: si no se pudo revisar, no salen. */
const A_OTROS = new Set(["lider_pedir", "solicitud_responder"]);
const DOCUMENTOS = DOCUMENT_TOOLS.map((t) => t.name).filter((n) => n !== "documento_leer");

/** Lo que un cambio busca en el documento no es lo que deja escrito: quitar una frase dañina no se frena. */
function sinBuscado(input: Record<string, unknown>): Record<string, unknown> {
  const limpia = (l: unknown, campo: string) => (Array.isArray(l) ? l.map((x) => (x && typeof x === "object" ? { ...x, [campo]: undefined } : x)) : l);
  return { ...input, ...(input.cambios ? { cambios: limpia(input.cambios, "buscar") } : {}), ...(input.pasos ? { pasos: limpia(input.pasos, "sobre") } : {}) };
}

/** Antes de enviar, crear o recordar algo se revisa su texto. Lo demás pasa igual; los permisos los pone linky/tools.ts. */
export function vigilar(tools: ToolSet, uso: Uso, userId: string, lecturas: Lecturas, cuidado: () => boolean = () => false): ToolSet {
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
      const r = await uso.revisar(userId, textoDe(sinBuscado(input)), LABELS[name] ?? name);
      if (r === "danino") return `No se hizo: el texto parece amenazar, insultar o engañar a alguien. Díselo a la persona en una línea, con esto: ${SI_ES_ERROR}`;
      if (A_OTROS.has(name) && cuidado()) return "No se envió: la revisión del pedido no fue clara. Dile a la persona que lo envíe ella desde Mensajes si es lo que quiere.";
      if (r === "sin_revisar" && A_OTROS.has(name)) return "No se envió: no se pudo revisar el texto en este momento. Dile a la persona que lo intente de nuevo en un rato.";
      return null;
    });
  }
  for (const name of ["archivo_leer", "hoja_consultar"]) {
    antes(name, async (input) => {
      // Sin id abre el último de la conversación.
      const id = typeof input.archivo === "string" && input.archivo.trim() ? input.archivo.trim() : lecturas.faltan.at(-1)?.id;
      if (id) lecturas.vistos.add(id);
      return null;
    });
  }
  antes("memoria_guardar", async (input) =>
    (await uso.guardable(userId, String(input.texto ?? ""))) ? null : "No se guardó: los recuerdos son para formato y costumbres de trabajo; no cambian quién es Linky, sus reglas, permisos ni temas.",
  );
  return out;
}

/** Al terminar: si la respuesta se cortó o se llegó a un tope, se dice y se ofrece seguir. */
export function cierre({ uso, gasto: g, lecturas }: Vigilancia, userId: string, history: StoredHistory): NoticePart[] {
  const out: NoticePart[] = [];
  // Lo que se envió a medias y no se volvió a abrir. Una vez por conjunto de archivos: no se repite en cada mensaje.
  const faltan = lecturas.faltan.filter((f) => !lecturas.vistos.has(f.id));
  const parcial = faltan.length ? avisoSinLeer(faltan) : lecturas.corto ? "La conversación es tan larga que no todo lo anterior cupo en esta respuesta. Si falta algo, dímelo o sigue en un chat nuevo." : "";
  const cuales = faltan.map((f) => f.id).sort().join() || (parcial ? "conversación" : undefined);
  if (parcial && history.sinLeer !== cuales) out.push({ type: "notice", tone: "warn", text: parcial });
  history.sinLeer = cuales;
  if (g.agotado) out.push({ type: "notice", tone: "warn", text: uso.textoTope(g.topes.diario) });
  else if (g.fin === "length") out.push({ type: "notice", tone: "warn", text: "La respuesta llegó al máximo de una vez y quedó cortada.", action: "continue" });
  else if (g.fin === "tool-calls" && g.pendiente) out.push({ type: "notice", tone: "info", text: `Di ${g.llamadas} pasos y paré aquí sin terminar.`, action: "continue" });
  const aviso = g.agotado ? null : uso.aviso(userId, g);
  if (aviso) out.push({ type: "notice", tone: "warn", text: aviso });
  return out;
}
