/**
 * Herramientas del asistente sobre los archivos de la conversación: consultar una hoja completa y leer páginas de un documento. El
 * trabajo va en el hilo aislado y al modelo solo vuelve el resultado, con cuántas filas o páginas se revisaron.
 */
import { isExpected } from "../errors.js";
import type { Files } from "./files.js";
import { CALCS, FILTERS, JOINS, PERIODS, type Query } from "./query/run.js";

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const int = (description: string) => ({ type: "integer", description });
const pick = (values: readonly string[], description?: string) => ({ type: "string", enum: [...values], ...(description ? { description } : {}) });
const list = (items: unknown, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

const filters = (description: string) => list(object({ columna: str(), es: pick(FILTERS), valor: str(), valores: list({ type: "string" }, "Para «entre» (dos) y «en» (varios).") }, ["columna", "es"]), description);

export const FILE_TOOLS = [
  {
    name: "hoja_consultar",
    description:
      "Consulta todas las filas de un Excel, CSV u OpenDocument de la persona: filtra, agrupa, suma, cuenta, promedia, ordena y cruza. Es la forma de responder " +
      "sobre una hoja grande: lo que ves de ella en el chat es solo un ejemplo. Devuelve cuántas filas revisó, cuántas cumplen, el resultado y avisos (totales que se dejaron por fuera, celdas raras).",
    schema: object({
      archivo: str("Id del adjunto (por defecto, la última hoja de la conversación)."),
      hoja: str("Nombre de la pestaña (por defecto, la que tiene más filas)."),
      filtros: filters("Deben cumplirse todos. Números con punto decimal y sin miles; fechas AAAA-MM-DD, AAAA-MM o AAAA. Sin distinguir tildes ni mayúsculas."),
      cualquiera: { type: "boolean", description: "Basta con que se cumpla un filtro." },
      agrupar: list(object({ columna: str(), por: pick(PERIODS, "Si es una fecha.") }, ["columna"])),
      calcular: list(object({ operacion: pick(CALCS, "cuenta sin columna: filas; unicos: valores distintos."), columna: str(), nombre: str("Cómo llamarlo en el resultado."), filtros: filters("Solo para este cálculo.") }, ["operacion"])),
      nuevas: list(object({ nombre: str(), expresion: str("Con columnas entre corchetes: [Cantidad] * [Precio].") }, ["nombre", "expresion"]), "Columnas calculadas."),
      columnas: list({ type: "string" }, "Cuáles mostrar, si no agrupas."),
      ordenar: list(object({ columna: str("Del archivo o del resultado."), sentido: pick(["asc", "desc"]) }, ["columna"])),
      limite: int("Filas a mostrar: 50 por defecto, 200 como máximo. Los cálculos siempre usan todas."),
      desde: int("Para seguir donde quedó."),
      cruzar: object(
        { archivo: str("Id del otro archivo (por defecto, el mismo)."), hoja: str("La otra pestaña."), columna: str("De esta hoja."), con: str("Su pareja en la otra."), traer: list({ type: "string" }, "Columnas de la otra."), tipo: pick(JOINS, "Qué filas quedan.") },
        ["columna", "con"],
      ),
      encabezado: int("Fila de los títulos, si no es la que se detectó."),
      totales: { type: "boolean", description: "true: incluye las filas de totales que trae la hoja." },
    }),
  },
];

export const FILE_LABELS: Record<string, string> = { hoja_consultar: "Consultando la hoja completa" };
const NAMES = new Set(FILE_TOOLS.map((t) => t.name));
export const isFileTool = (name: string) => NAMES.has(name);
/** Las que conviene tener a la vista según lo que hay adjunto. */
export const fileToolsFor = (types: string[]): string[] => (types.some((t) => /spreadsheet|excel|csv|tab-separated/.test(t)) ? ["hoja_consultar"] : []);

type Ctx = { user: { id: string }; conversationId: string; files: Files };
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

export async function runFileTool(_name: string, input: Record<string, unknown>, ctx: Ctx): Promise<{ ok: boolean; text: string }> {
  const { archivo, cruzar, ...rest } = input as Query & { archivo?: string; cruzar?: NonNullable<Query["cruzar"]> & { archivo?: string } };
  const id = typeof archivo === "string" && UUID.test(archivo.trim()) ? archivo.trim() : await ctx.files.lastSheet(ctx.user.id, ctx.conversationId);
  if (!id) return { ok: false, text: "En esta conversación no hay una hoja de cálculo." };
  const { archivo: otro, ...link } = cruzar ?? ({} as { archivo?: string });
  try {
    const r = await ctx.files.query(ctx.user.id, id, { ...rest, ...(cruzar ? { cruzar: link as Query["cruzar"] } : {}) }, otro && UUID.test(otro.trim()) ? otro.trim() : undefined);
    return { ok: r.ok, text: r.text };
  } catch (e) {
    if (isExpected(e)) return { ok: false, text: (e as Error).message };
    throw e;
  }
}
