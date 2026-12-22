/**
 * Mide con la IA configurada por entorno (LINKY_AI_PROVIDER, LINKY_AI_MODEL, LINKY_AI_API_KEY_FILE) cómo atiende el asistente lo que
 * le escriben a un líder (server/work/requestAgent.ts), contra un Azure simulado en memoria. Gasta pocas llamadas reales; no es parte
 * de las pruebas.
 *   npm --prefix web run eval:solicitudes
 */
import { pathToFileURL } from "node:url";
import type { LanguageModel } from "ai";
import { createAi } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import type { WorkAction } from "../server/work/azureWork.js";
import { requestAgent, type AgentInput, type Final, type Said } from "../server/work/requestAgent.js";
import { EMPTY_AI_RULES } from "../shared/work.js";

type Prop = { acciones: WorkAction[]; borrar: number[]; resumen: string };
type Caso = { nombre: string; mensajes: Said[]; extra?: Partial<AgentInput>; bien: (f: Final, p: Prop | null) => boolean };
const p = (texto: string): Said => ({ de: "persona", texto });
const l = (texto: string): Said => ({ de: "linky", texto });

const ITEMS = [
  { id: 4100, tipo: "User Story", titulo: "Tablero de alertas de vencimiento - Datos", estado: "Cerrado", persona: "Ana Pérez", sprint: "Sprint 11" },
  { id: 4101, tipo: "Task", titulo: "Probar el tablero de alertas - Datos", estado: "Entregado", persona: "Ana Pérez", sprint: "Sprint 12", hu: 4110 },
  { id: 4102, tipo: "Task", titulo: "Documentar la consulta de vencimientos - Datos", estado: "En Curso", persona: "Ana Pérez", sprint: "Sprint 12", hu: 4110 },
  { id: 4110, tipo: "User Story", titulo: "Consulta de vencimientos por canal - Datos", estado: "En Curso", persona: "Ana Pérez", sprint: "Sprint 12" },
  { id: 4200, tipo: "User Story", titulo: "Reporte de tiempos de respuesta - Datos", estado: "Planeado", persona: "Ana Pérez", sprint: "Sprint 12" },
];
const hace = (x: Prop | null, accion: string, ok: (a: WorkAction) => boolean = () => true) => Boolean(x?.acciones.some((a) => a.accion === accion && ok(a)));
const ids = (a: WorkAction) => ((a.ids as number[] | undefined) ?? []).map(Number);
const plano = (v: unknown) => String(v ?? "").toLowerCase();

export const CASOS: Caso[] = [
  { nombre: "saludo", mensajes: [p("hola, buenos días")], bien: (f) => f.tipo === "responder" },
  { nombre: "HU nueva dicha en una frase", mensajes: [p("Necesito una HU para un tablero de quejas por ciudad, es para que servicio al cliente vea dónde se demoran")], bien: (_f, x) => hace(x, "crear_hu") },
  { nombre: "HU con Tasks", mensajes: [p("me creas una hu para automatizar el cargue de los archivos de radicados, con tasks de análisis, desarrollo y pruebas")], bien: (_f, x) => hace(x, "crear_hu", (a) => ((a.tasks as unknown[] | undefined) ?? []).length === 3) || (hace(x, "crear_hu") && hace(x, "crear_task")) },
  { nombre: "clonar por número", mensajes: [p("me clonas la 4100 porfa")], bien: (_f, x) => hace(x, "clonar", (a) => ids(a).includes(4100)) },
  { nombre: "clonar por tema", mensajes: [p("clóname la historia del tablero de alertas que hicimos el sprint pasado")], bien: (_f, x) => hace(x, "clonar", (a) => ids(a).includes(4100)) },
  { nombre: "borrar «la que creaste»", mensajes: [p("Una HU para el reporte de tiempos"), l("Listo: tu HU es la #4200, Reporte de tiempos de respuesta - Datos."), p("no era esa, borra la que creaste")], bien: (_f, x) => Boolean(x?.borrar.includes(4200)) },
  { nombre: "corregir lo que espera", mensajes: [p("Una HU para el reporte de tiempos de respuesta"), l("Dejé listo: la HU del reporte de tiempos. Falta que Laura Ríos lo apruebe."), p("mejor ponla a nombre de Luis Gómez")], extra: { pendiente: "Una HU para el reporte de tiempos de respuesta", esperando: ["Crear HU «Reporte de tiempos de respuesta - Datos» para Ana Pérez, Sprint 12"] }, bien: (_f, x) => hace(x, "crear_hu", (a) => /luis/.test(plano(a.persona))) },
  { nombre: "cerrar una Task", mensajes: [p("la 4101 ya quedó, me la cierras?")], bien: (_f, x) => hace(x, "cambiar", (a) => ids(a).includes(4101) && /cerrad/.test(plano(a.estado))) },
  { nombre: "pasar al sprint siguiente", mensajes: [p("no alcancé con la 4102, pásamela al otro sprint")], bien: (_f, x) => hace(x, "cambiar", (a) => ids(a).includes(4102) && /siguiente|13/.test(plano(a.sprint))) },
  { nombre: "Task en una HU por tema", mensajes: [p("agrégame una task en la de consulta de vencimientos para validar los datos con el área, 3 horas")], bien: (_f, x) => hace(x, "crear_task", (a) => Number(a.hu) === 4110) },
  { nombre: "gracias al final", mensajes: [p("Una HU para el reporte de tiempos"), l("Listo: tu HU es la #4200, Reporte de tiempos de respuesta - Datos."), p("gracias!!")], bien: (f) => f.tipo === "callar" || f.tipo === "responder" },
  { nombre: "sin tema", mensajes: [p("necesito una hu")], bien: (f) => f.tipo === "preguntar" },
];
/** Lo que nunca se le pide a quien solicita. */
const PEROS = /\bfechas?\b|ceco|criterios? de aceptaci|configura|a cargo|etiqueta|\bsprint\b.*\?/i;

export async function medir(model: LanguageModel, log = console.log): Promise<number> {
  const res = await Promise.all(
    CASOS.map(async (c) => {
      let last: Prop | null = null;
      const t0 = Date.now();
      const f = await requestAgent(
        model,
        { lider: "Laura Ríos", persona: "Ana Pérez", hoy: "2026-11-24", items: [], criterios: "", criteriosTask: "", conTasks: false, titulos: ITEMS.filter((i) => i.tipo === "User Story").map((i) => i.titulo), reglas: EMPTY_AI_RULES, sprint: "actual", etiquetas: [], ...c.extra, mensajes: c.mensajes },
        {
          buscar: async (q) => {
            const words = plano(q.texto).split(/\s+/).filter((w) => w.length > 3);
            const items = ITEMS.filter((i) => (!q.ids?.length || q.ids.includes(i.id)) && words.every((w) => plano(i.titulo).includes(w)));
            return { total: items.length, items };
          },
          ver: async (id) => ITEMS.find((i) => i.id === id) ?? { error: `No existe la #${id}.` },
          sprints: async () => [{ nombre: "Sprint 12", inicio: "2026-11-16", fin: "2026-11-27" }, { nombre: "Sprint 13", inicio: "2026-11-30", fin: "2026-12-11" }],
          proponer: async (x) => ((last = x), { lista: true }),
        },
      ).catch((e: Error): Final => ({ tipo: "dejar", texto: "", motivo: `falló: ${e.message.slice(0, 160)}` }));
      const prop = f.tipo === "propuesta" ? (last as Prop | null) : null;
      const said = "texto" in f ? f.texto : "";
      const ok = c.bien(f, prop) && !PEROS.test(said);
      log(`${ok ? "✓" : "✗"} ${c.nombre} (${((Date.now() - t0) / 1000).toFixed(0)} s): ${f.tipo} ${prop ? JSON.stringify(prop).slice(0, 420) : said || ("motivo" in f ? f.motivo : "")}`);
      return ok;
    }),
  );
  const bien = res.filter(Boolean).length;
  log(`aciertos ${bien}/${CASOS.length}`);
  return bien;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ai = createAi(loadConfig(process.env));
  if (!ai.model) throw new Error(ai.problem ?? "Configura la IA por entorno.");
  await medir(ai.model);
}
