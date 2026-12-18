/**
 * Plan de trabajo del área: una hoja (de Google o un Excel en Drive) con una pestaña por persona. Filas de Hito (una por HU) y,
 * debajo, sus Tareas (una por Task de Azure), con columnas de semanas donde cada celda dice cómo va esa semana.
 *
 * El líder dice el formato: qué columna es qué, cómo se reconoce un Hito y una Tarea, las columnas de semanas y los códigos de
 * estado. Las columnas del formato le dicen a Linky dónde escribir sin errores; no limitan a la persona, que en su pestaña puede
 * cambiar lo que quiera. Crear, renombrar y borrar pestañas es solo del líder.
 */
import { z } from "zod";
import { MSG } from "./messages.js";

export const PLAN_ROLES = ["nivel", "real", "estimado", "tarea", "observacion", "responsable", "tipo", "duracion", "inicio", "fin", "predecesoras"] as const;
export type PlanRole = (typeof PLAN_ROLES)[number];
export const PLAN_ROLE_LABEL: Record<PlanRole, string> = {
  nivel: "Nivel",
  real: "% real",
  estimado: "% estimado",
  tarea: "Tarea",
  observacion: "Observación",
  responsable: "Responsable",
  tipo: "Tipo (Hito o Tarea)",
  duracion: "Duración (semanas)",
  inicio: "Fecha de inicio",
  fin: "Fecha de fin",
  predecesoras: "Predecesoras",
};
/** Cómo reconoce Linky cada columna por su título, para proponer el formato. */
export const PLAN_ROLE_TITLE: Record<PlanRole, RegExp> = {
  nivel: /^nivel/,
  real: /real/,
  estimado: /est/,
  tarea: /^tarea|^actividad/,
  observacion: /^observ/,
  responsable: /^respons/,
  tipo: /^tipo/,
  duracion: /^duraci/,
  inicio: /ini/,
  fin: /^fecha fin|^fin/,
  predecesoras: /^predece/,
};

export const PLAN_STATES = ["planeado", "en_curso", "terminado", "atrasado"] as const;
export type PlanState = (typeof PLAN_STATES)[number];
export const PLAN_STATE_LABEL: Record<PlanState, string> = { planeado: "Planeado", en_curso: "En curso", terminado: "Terminado", atrasado: "Atrasado" };

/** Lo que Linky escribe en una fila nueva. {numero} y {titulo}: los de la Task o la HU. */
export const PLAN_TEXTS = { tarea: "{titulo}", observacion: "- Tarea: {numero}. {titulo}", hito: "{titulo}", hitoObservacion: "{titulo} ({numero})" } as const;

const letter = z
  .string({ error: MSG.invalid })
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{1,3}$/, { error: "Usa la letra de la columna, como E." });
const short = (max: number) => z.string({ error: MSG.required }).trim().min(1, { error: MSG.required }).max(max, { error: MSG.tooLong(max) });
const code = z.string({ error: MSG.required }).trim().min(1, { error: MSG.required }).max(10, { error: MSG.tooLong(10) });
const ymd = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, { error: "Elige el lunes de la primera semana." });
const template = (max: number) => z.string().trim().max(max, { error: MSG.tooLong(max) });

export const colNumber = (l: string) => [...l.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

export const planFormatSchema = z
  .object({
    /** La pestaña de la que salen las de cada persona. */
    modelo: z.number({ error: "Elige la pestaña modelo." }).int().nonnegative(),
    /** Fila de los títulos. */
    encabezado: z.number({ error: MSG.invalid }).int().min(1, { error: MSG.invalid }).max(100, { error: MSG.invalid }),
    columnas: z.partialRecord(z.enum(PLAN_ROLES), letter).default({}),
    /** Lo que dice la columna Tipo en una fila de Hito y en una de Tarea. */
    hito: short(40).default("Hito"),
    tarea: short(40).default("Tareas"),
    /** Columnas de semanas, seguidas, de una semana cada una. `lunes`: el lunes de la primera. */
    semanas: z.object({ desde: letter, hasta: letter, lunes: ymd }).nullable().default(null),
    estados: z.object({ planeado: code, en_curso: code, terminado: code, atrasado: code }).default({ planeado: "1", en_curso: "3", terminado: "2", atrasado: "0" }),
    textos: z
      .object({ tarea: template(300).default(PLAN_TEXTS.tarea), observacion: template(300).default(PLAN_TEXTS.observacion), hito: template(300).default(PLAN_TEXTS.hito), hitoObservacion: template(300).default(PLAN_TEXTS.hitoObservacion) })
      .default({ ...PLAN_TEXTS }),
  })
  .refine((f) => Boolean(f.columnas.tipo && f.columnas.observacion), { error: "Di cuál es la columna Tipo y cuál la de Observación: con ellas Linky encuentra cada Hito y cada Tarea.", path: ["columnas"] })
  .refine((f) => !f.semanas || colNumber(f.semanas.desde) <= colNumber(f.semanas.hasta), { error: "La primera semana va antes de la última.", path: ["semanas"] })
  .refine((f) => new Set(Object.values(f.estados)).size === 4, { error: "Cada estado lleva su propio código.", path: ["estados"] })
  .refine((f) => !f.semanas || new Date(`${f.semanas.lunes}T12:00:00Z`).getUTCDay() === 1, { error: "La primera semana empieza un lunes.", path: ["semanas"] })
  .refine((f) => plainText(f.hito) !== plainText(f.tarea), { error: "Hito y Tarea se escriben distinto en la columna Tipo.", path: ["tarea"] });
export type PlanFormat = z.infer<typeof planFormatSchema>;
export type PlanFormatInput = z.input<typeof planFormatSchema>;

const tabName = z
  .string({ error: MSG.required })
  .trim()
  .min(1, { error: MSG.required })
  .max(31, { error: "El nombre de una pestaña lleva hasta 31 letras." })
  .refine((s) => !/[\\/?*[\]:]/.test(s), { error: "El nombre de una pestaña no lleva \\ / ? * [ ] :" });

export const PlanSchemas = {
  format: z.object({ formato: planFormatSchema }),
  suggest: z.object({ gid: z.coerce.number().int().nonnegative() }),
  /** Lo que el líder hace con las pestañas: crear la de una persona desde la modelo, renombrar o borrar. */
  tab: z.discriminatedUnion("accion", [
    z.object({ accion: z.literal("crear"), persona: z.uuid({ error: MSG.invalid }), nombre: tabName }),
    z.object({ accion: z.literal("renombrar"), gid: z.number().int().nonnegative(), nombre: tabName }),
    z.object({ accion: z.literal("borrar"), gid: z.number().int().nonnegative() }),
  ]),
};
export type PlanTabAction = z.infer<typeof PlanSchemas.tab>;

/** El plan en la hoja del líder: el formato y la pestaña de cada persona. */
export type PlanBody = { formato: PlanFormat; personas: Array<{ persona: string; gid: number }> };
/** Lo que ve el líder (con nombres) y lo que ve la persona (su pestaña). */
export type PlanView = { formato: PlanFormat; personas?: Array<{ persona: string; nombre: string; gid: number; pestana: string }>; /** La persona: su pestaña. */ suya?: { gid: number; pestana: string } };
export type PlanSuggestion = { formato: PlanFormatInput; columnas: string[]; avisos: string[] };

export function plainText(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}
export const letterOf = (c: number) => {
  let s = "";
  for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** El lunes de la semana de un día. */
export const mondayOf = (ymd: string) => addDays(ymd, -((new Date(`${ymd}T12:00:00Z`).getUTCDay() + 6) % 7));

/**
 * Propone el formato desde las primeras filas de la pestaña modelo: la fila de títulos, cada columna por su título y las semanas
 * (títulos S1, S2… bajo una fila de meses). El lunes de la primera semana sale del mes y del número de semana; el líder lo confirma.
 */
export function suggestPlan(sample: string[][], gid: number, today: string): PlanSuggestion {
  let encabezado = 0, most = 1;
  sample.forEach((r, i) => {
    const n = r.filter((v) => v.trim()).length;
    if (n > most) [encabezado, most] = [i + 1, n];
  });
  const titles = encabezado ? sample[encabezado - 1] : [];
  const columnas: Partial<Record<PlanRole, string>> = {};
  const avisos: string[] = [];
  titles.forEach((t, i) => {
    const p = plainText(t);
    if (!p) return;
    const role = PLAN_ROLES.find((r) => !columnas[r] && PLAN_ROLE_TITLE[r].test(p) && !(r === "fin" && /ini/.test(p)) && !(r === "estimado" && /real/.test(p)));
    if (role) columnas[role] = letterOf(i + 1);
  });
  const weeks = titles.flatMap((t, i) => (/^s\s?\d$/i.test(t.trim()) ? [i + 1] : []));
  let semanas: PlanFormatInput["semanas"] = null;
  if (weeks.length) {
    const first = weeks[0];
    const months = encabezado > 1 ? sample[encabezado - 2] : [];
    let month = -1;
    for (let c = first; c >= 1 && month < 0; c--) month = MONTHS.indexOf(plainText(months[c - 1] ?? ""));
    const n = Number(/\d/.exec(titles[first - 1])![0]);
    let lunes = "";
    if (month >= 0) {
      // El año que deja esa semana más cerca de hoy.
      const year = Number(today.slice(0, 4));
      const options = [year - 1, year, year + 1].map((y) => {
        const d1 = `${y}-${String(month + 1).padStart(2, "0")}-01`;
        const firstMonday = addDays(d1, (8 - new Date(`${d1}T12:00:00Z`).getUTCDay()) % 7);
        return addDays(firstMonday, (n - 1) * 7);
      });
      lunes = options.sort((a, b) => Math.abs(Date.parse(a) - Date.parse(today)) - Math.abs(Date.parse(b) - Date.parse(today)))[0];
    } else avisos.push("No encontré el mes de la primera semana: escribe el lunes en que empieza.");
    semanas = { desde: letterOf(first), hasta: letterOf(weeks[weeks.length - 1]), lunes };
  } else avisos.push("No encontré columnas de semanas (títulos S1, S2…): elígelas si las hay.");
  for (const r of ["tipo", "observacion"] as const) if (!columnas[r]) avisos.push(`No encontré la columna «${PLAN_ROLE_LABEL[r]}»: elígela.`);
  return { formato: { modelo: gid, encabezado: encabezado || 1, columnas, semanas }, columnas: titles, avisos };
}

/** La columna de la semana de un día, o null si la hoja no la tiene. */
export function weekColumn(f: PlanFormat, ymd: string): number | null {
  if (!f.semanas) return null;
  const k = Math.round((Date.parse(`${mondayOf(ymd)}T12:00:00Z`) - Date.parse(`${f.semanas.lunes}T12:00:00Z`)) / (7 * 86_400_000));
  const c = colNumber(f.semanas.desde) + k;
  return k >= 0 && c <= colNumber(f.semanas.hasta) ? c : null;
}

/** El lunes de cada columna de semana (para mostrarlo al líder). */
export function weekDays(f: PlanFormat): Array<{ columna: string; lunes: string }> {
  if (!f.semanas) return [];
  const a = colNumber(f.semanas.desde), b = colNumber(f.semanas.hasta);
  return Array.from({ length: Math.min(200, b - a + 1) }, (_, i) => ({ columna: letterOf(a + i), lunes: addDays(f.semanas!.lunes, i * 7) }));
}

/** {numero} y {titulo} por los de la Task o la HU. */
export const fillPlanText = (t: string, it: { id: number; titulo: string }) => t.replace(/\{numero\}/g, String(it.id)).replace(/\{titulo\}/g, it.titulo).trim();
