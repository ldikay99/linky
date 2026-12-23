/**
 * Hojas de cálculo por el puente. La persona vincula una con su enlace; un líder dice qué pestaña o qué filas son de cada quien.
 * Cada cambio se lee en vivo, se muestra con antes y después, se aprueba y se aplica con el permiso de Google de esa persona.
 * Los límites se revisan aquí y otra vez en el script, que además se detiene si algo cambió desde la vista previa.
 */
import { createHash } from "node:crypto";
import { MSG } from "../../shared/messages.js";
import { DriveSchemas, PUENTE, PuenteSchemas, cannot, columnName, ownerOf, parseCell, seenOutside, sheetIdOf, type DriveFile, type RawValue, type SheetBody, type SheetChange, type SheetLimit, type SheetPreview, type SheetRead, type SheetReadRow, type SheetShareBody, type SheetTab, type SheetView, type SheetsView } from "../../shared/puente.js";
import { suggestPlan as suggestFrom, type PlanFormat, type PlanSuggestion, type PlanTabAction } from "../../shared/plan.js";
import { leadsTeam, roleCan } from "../../shared/roles.js";
import { todayYmd } from "../../../agent/lib/planning/dates.js";
import { shiftFormula } from "../documents/edit/refs.js";
import { expected } from "../errors.js";
import type { Store, UserRow } from "../store/db.js";
import type { GoogleTaskRow } from "../store/puente.js";
import { NATIVE_SHEET, createExcel, expectedIn } from "./excel.js";
import { arrange, shapeNotes, shapeOf, describe, titlesOf, type CellStyle, type ShapeAsk } from "./filas.js";
import { newRowLine, type PlanInsert } from "./plan.js";
import type { Puente } from "./puente.js";

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
const nameOf = (u: UserRow) => u.name || u.email || "Sin nombre";
const plainName = (s: string) => s.trim().toLowerCase();

export type CellValue = { tipo: "texto" | "numero" | "fecha" | "si_no" | "vacio" | "formula"; valor: RawValue };
type Cell = { f: number; c: number; antes: CellValue & { formula?: string }; despues: CellValue; /** Una fórmula que ya estaba en la hoja (de su fila modelo, o la que tenía). */ copiada?: true };
/**
 * Un cambio completo: lo que se firma, lo que recibe el script y lo que se muestra. `huellas`: las filas que deben seguir igual (las
 * del cambio y las de `verificar`). `excel`: la versión del archivo de Drive que se vio (md5).
 */
export type Change = { archivo: string; gid: number; encabezado: number; limite: SheetLimit; celdas: Cell[]; huellas: Record<string, string>; titulos: Record<string, string>; /** Lo que va encima de esos títulos (el mes de cada semana), si la vista previa lo mostró. */ arriba?: Record<string, string>; formulas: boolean; verificar?: Array<{ f: number; c: number; valor: string }>; excel?: { md5: string }; hoja: string; pestana: string; resumen: string[]; avisos: string[]; deshace?: string; /** Filas nuevas, de abajo hacia arriba, después de escribir las celdas. */ insertar?: PlanInsert[]; /** Filas que se borran al final, con el número que tenían en la vista previa. */ borrar?: number[]; /** Celdas que cambian de formato. */ estilos?: CellStyle[] };
/** `plan`: la pestaña es la de la persona en el plan del área (o la propia del líder en su plan). */
type Access = { id: string; archivo: string; titulo: string; de?: string; excel?: boolean; sola?: boolean; pestanas: Array<SheetTab & { limite: SheetLimit; plan?: PlanFormat }>; planDe?: { personas: Array<{ persona: string; gid: number }>; formato: PlanFormat } };
/** `exacto`: al deshacer, el valor tal como estaba (un texto «5» no se vuelve número). */
export type CellInput = { celda: string; valor?: unknown; formula?: string; exacto?: { tipo: CellValue["tipo"]; valor: RawValue }; /** La puso Linky para respetar la forma de la hoja: ya se dice en la línea de su fila. */ auto?: true; /** Se agrega a su línea. */ nota?: string };

const typeOf = (v: RawValue): CellValue["tipo"] => (v === "" ? "vacio" : typeof v === "number" ? "numero" : typeof v === "boolean" ? "si_no" : typeof v === "object" ? "fecha" : "texto");
const show = (v: CellValue & { formula?: string }, text?: string) => (v.formula ? `${text ?? ""} (fórmula ${v.formula})`.trim() : v.tipo === "vacio" ? "vacía" : text !== undefined ? text : typeof v.valor === "object" ? v.valor.fecha : v.tipo === "si_no" ? (v.valor ? "sí" : "no") : v.tipo === "numero" ? String(v.valor).replace(".", ",") : String(v.valor));
const hashOf = (c: Change) => createHash("sha256").update(JSON.stringify([c.archivo, c.gid, c.encabezado, c.limite, c.celdas, c.huellas, c.titulos, c.formulas, c.verificar ?? null, c.excel ?? null, ...(c.arriba ? [{ arriba: c.arriba }] : []), ...(c.insertar?.length ? [c.insertar] : []), ...(c.borrar?.length || c.estilos?.length ? [{ borrar: c.borrar ?? [], estilos: c.estilos ?? [] }] : [])])).digest("hex");
/** Lo que hizo un cambio, en pocas palabras. */
const didWhat = (b: Change): string => {
  const n = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
  const added = (b.insertar ?? []).reduce((k, x) => k + x.filas.length, 0);
  return [...n(added, "fila nueva", "filas nuevas"), ...n(b.borrar?.length ?? 0, "fila borrada", "filas borradas"), ...(b.celdas.length || !(added || b.borrar?.length || b.estilos?.length) ? [`${b.celdas.length} celda${b.celdas.length === 1 ? "" : "s"}`] : []), ...(b.estilos?.length && !b.celdas.length && !added ? [`formato de ${b.estilos.length} ${b.estilos.length === 1 ? "celda" : "celdas"}`] : [])].join(", ");
};
/** Versión del puente de Google que sabe insertar filas y cambiar pestañas. */
const PLAN_BRIDGE = 4;
/** La que además borra filas y ve y pone colores. */
const SHAPE_BRIDGE = 7;
const OLD_SHAPE = "En una hoja de Google, borrar filas y cambiar colores necesita la versión nueva del puente: quien administra Linky la publica en Personas › Plataforma › Puente de Google y luego la persona pulsa Volver a conectar Google. En un Excel de Drive ya funciona.";
export const NEW_BRIDGE = "Para el plan del área hace falta la versión nueva del puente de Google: quien administra Linky la publica en Personas › Plataforma › Puente de Google y luego cada persona pulsa Volver a conectar Google.";

/** Lo que pide el asistente, como lo tomaría la hoja al escribirlo en la celda. */
function valueOf(v: unknown): CellValue {
  if (v === null || v === undefined || v === "") return { tipo: "vacio", valor: "" };
  if (typeof v === "boolean") return { tipo: "si_no", valor: v };
  if (typeof v === "number" && Number.isFinite(v)) return { tipo: "numero", valor: v };
  const s = String(v);
  if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s) && !Number.isNaN(Date.parse(s))) return { tipo: "fecha", valor: { fecha: s } };
  if (/^-?(0|[1-9]\d{0,14})([.,]\d{1,10})?$/.test(s.trim())) return { tipo: "numero", valor: Number(s.trim().replace(",", ".")) };
  return { tipo: "texto", valor: s };
}

/** Funciones en español que la gente escribe y Apps Script solo entiende en inglés. */
const ES: Record<string, string> = { SUMA: "SUM", SI: "IF", PROMEDIO: "AVERAGE", CONTAR: "COUNT", CONTARA: "COUNTA", "CONTAR.SI": "COUNTIF", "CONTAR.SI.CONJUNTO": "COUNTIFS", "SUMAR.SI": "SUMIF", "SUMAR.SI.CONJUNTO": "SUMIFS", BUSCARV: "VLOOKUP", BUSCARX: "XLOOKUP", Y: "AND", O: "OR", NO: "NOT", REDONDEAR: "ROUND", "SI.ERROR": "IFERROR", HOY: "TODAY", AHORA: "NOW", MAX: "MAX", MIN: "MIN", CONCATENAR: "CONCATENATE", FECHA: "DATE", DIA: "DAY", MES: "MONTH", AÑO: "YEAR", FILTRAR: "FILTER", ORDENAR: "SORT", UNICOS: "UNIQUE", COINCIDIR: "MATCH", INDICE: "INDEX" };
/** Funciones que se conectan con otro sitio o archivo. */
const OUTSIDE = /\b(IMPORT(DATA|XML|HTML|FEED|RANGE)|IMAGE|WEBSERVICE|GOOGLEFINANCE|RTD)\s*\(/i;
/** Una fórmula en español (`;` y coma decimal) pasa a la forma en inglés, la de los archivos de Excel; los textos entre comillas no se tocan. */
export function normalizeFormula(raw: string): string {
  const f = raw.trim().startsWith("=") ? raw.trim() : `=${raw.trim()}`;
  return f
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, i) => {
      if (i % 2) return part;
      const translated = part.replace(/([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9.]*)(?=\()/gi, (n) => ES[n.toUpperCase().replace("Í", "I").replace("Ú", "U")] ?? n);
      return f.includes(";") ? translated.replace(/(\d),(\d)/g, "$1.$2").replace(/;/g, ",") : translated;
    })
    .join("");
}

/**
 * La misma fórmula con los separadores del idioma de la hoja: donde el decimal es la coma, Google separa los argumentos con `;` (y las
 * columnas de una matriz con `\\`) y con comas da error, aunque la escriba un script. Los nombres de las funciones van en inglés.
 */
export function localFormula(f: string, idioma: string): string {
  let comma = false;
  try {
    comma = new Intl.NumberFormat(idioma.replace("_", "-")).format(1.5).includes(",");
  } catch {
    // Un idioma que no se conoce: como en inglés.
  }
  if (!idioma || !comma) return f;
  const open: string[] = [];
  return f
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/(\d)\.(\d)|[(){},]/g, (m, a?: string, b?: string) => {
            if (a !== undefined) return `${a},${b}`;
            if (m === "(" || m === "{") open.push(m);
            else if (m !== ",") open.pop();
            else return open.length ? (open.at(-1) === "{" ? "\\" : ";") : m; // fuera de paréntesis solo puede ser un decimal
            return m;
          }),
    )
    .join("");
}

/** Fila de títulos: entre las primeras, la que tiene más columnas con texto. 0 si la pestaña está vacía. */
export function headerRow(sample: string[][]): number {
  let best = 0, most = 1;
  sample.forEach((r, i) => {
    const n = r.filter((v) => v.trim()).length;
    if (n > most) [best, most] = [i + 1, n];
  });
  return best;
}

export type Sheets = ReturnType<typeof createSheets>;
/** Cuánto espera quien aplica un cambio en un Excel de Drive antes de dejarlo corriendo solo. */
const EXCEL_WAIT_MS = 150_000;

export function createSheets(deps: { store: Store; puente: Puente }) {
  const { store, puente } = deps;
  const excel = createExcel({ puente });

  /** Las hojas que la persona puede usar: las suyas (completas) y lo que su líder, o un admin, le compartió. */
  async function access(user: UserRow): Promise<Access[]> {
    const [own, shares] = await Promise.all([store.sheets(user.id), store.sheetShares(user.id)]);
    const out: Access[] = own.map((s) => {
      const plan = s.body.plan;
      // El líder también puede tener su pestaña en su propio plan.
      const mine = plan?.personas.find((p) => p.persona === user.id);
      return {
        id: s.id,
        archivo: s.body.archivo,
        titulo: s.body.titulo,
        ...(s.body.excel ? { excel: true } : {}),
        ...(s.body.sola ? { sola: true } : {}),
        ...(plan ? { planDe: plan } : {}),
        pestanas: s.body.pestanas.map((p) => ({ ...p, limite: { tipo: "todo" as const }, ...(mine?.gid === p.gid ? { plan: plan!.formato, encabezado: plan!.formato.encabezado } : {}) })),
      };
    });
    for (const s of shares.filter((x) => x.toUser === user.id)) {
      const from = await store.userById(s.fromUser);
      // Quien la compartió ya no es su líder: deja de valer.
      if (!from || from.disabledAt || !((user.leaderId === from.id && user.leaderConfirmed) || (leadsTeam(from.role) && roleCan(from.role).everyone))) continue;
      const tab = { ...s.body.pestana, limite: s.body.limite, ...(s.body.plan ? { plan: s.body.plan } : {}) };
      const known = out.find((x) => x.id === s.sheetId);
      if (known) known.pestanas.push(tab);
      else out.push({ id: s.sheetId, archivo: s.body.archivo, titulo: s.body.titulo, de: nameOf(from), ...(s.body.excel ? { excel: true } : {}), pestanas: [tab] });
    }
    return out;
  }

  /** A quién puede compartirle: su equipo; un admin, a cualquiera. */
  async function team(user: UserRow): Promise<UserRow[]> {
    const can = roleCan(user.role);
    if (!can.teamView) return [];
    return (await store.listUsers()).filter((u) => u.id !== user.id && !u.disabledAt && (can.everyone || (u.leaderId === user.id && u.leaderConfirmed)));
  }

  async function find(user: UserRow, hoja: string, pestana?: string): Promise<{ sheet: Access; tab: Access["pestanas"][number] }> {
    const all = await access(user);
    if (!all.length) throw expected("No hay hojas vinculadas. Se vinculan con su enlace en Conectores › Google › Hojas de cálculo.", 404);
    const id = sheetIdOf(hoja)?.id;
    const q = plain(hoja);
    const sheet = all.find((s) => s.id === hoja || s.archivo === (id ?? hoja.trim())) ?? all.find((s) => plain(s.titulo) === q) ?? (q ? all.find((s) => plain(s.titulo).includes(q)) : all.length === 1 ? all[0] : undefined);
    if (!sheet) throw expected(`No hay una hoja vinculada que se llame así. Las que hay: ${all.map((s) => s.titulo).join(", ")}.`, 404);
    const t = plain(pestana ?? "");
    const tab = t ? (sheet.pestanas.find((p) => plain(p.nombre) === t) ?? sheet.pestanas.find((p) => plain(p.nombre).includes(t))) : sheet.pestanas.length === 1 ? sheet.pestanas[0] : undefined;
    if (!tab) throw expected(`${t ? "No hay una pestaña con ese nombre" : "Di en qué pestaña"}. Las que hay: ${sheet.pestanas.map((p) => p.nombre).join(", ")}.`, 404);
    return { sheet, tab };
  }

  /** El chat recibió el enlace (o el id) de una hoja que la persona no ha vinculado: se vincula con su permiso de Google. */
  async function reach(user: UserRow, hoja: string): Promise<void> {
    const id = sheetIdOf(hoja)?.id ?? (/^[\w-]{25,100}$/.test(hoja.trim()) ? hoja.trim() : null);
    if (!id || (await access(user)).some((s) => s.archivo === id || s.id === id)) return;
    await link(user, sheetIdOf(hoja) ? hoja : `https://docs.google.com/spreadsheets/d/${id}/edit`, true);
  }

  async function link(user: UserRow, enlace: string, sola = false): Promise<SheetView> {
    const ref = sheetIdOf(enlace);
    if (!ref) throw expected(MSG.sheetLink, 400);
    // Un Excel guardado en Drive se edita en su sitio; un enlace de Drive puede ser también de una hoja de Google.
    let isExcel = ref.excel;
    const asSheet = async () => PuenteSchemas.hojaInfo.parse(await puente.ask(user, "hoja_info", { archivo: ref.id }));
    const info = isExcel
      ? await excel.info(user, ref.id).catch((e: Error) => (NATIVE_SHEET.test(e.message) ? ((isExcel = false), asSheet()) : Promise.reject(e)))
      : await asSheet().catch((e: Error) => (/Excel/.test(e.message) ? ((isExcel = true), excel.info(user, ref.id)) : Promise.reject(e)));
    const body = {
      archivo: ref.id,
      titulo: info.titulo,
      ...(isExcel ? { excel: true } : {}),
      ...(sola ? { sola: true } : {}),
      pestanas: info.pestanas.map((p) => {
        const encabezado = headerRow(p.muestra);
        return { gid: p.gid, nombre: p.nombre, encabezado, columnas: encabezado ? p.muestra[encabezado - 1] : [], filas: p.filas };
      }),
    };
    const had = (await store.sheets(user.id)).find((s) => s.body.archivo === ref.id);
    const full: SheetBody = had?.body.plan ? { ...body, plan: had.body.plan } : body;
    const id = had ? had.id : await store.addSheet(user.id, full);
    if (had) {
      await store.saveSheet(user.id, id, full);
      if (full.plan) await syncPlanShares(user, id, full);
    }
    await store.audit(user.id, "sheets.link", had ? "actualizada" : "vinculada");
    return (await view(user)).hojas.find((h) => h.id === id)!;
  }

  async function setShares(user: UserRow, id: string, people: Array<{ persona: string; gid: number; encabezado: number; limite: SheetLimit }>): Promise<void> {
    const sheet = (await store.sheets(user.id)).find((s) => s.id === id);
    if (!sheet) throw expected(MSG.sheetNotFound, 404);
    const allowed = new Set((await team(user)).map((u) => u.id));
    if (people.some((p) => !allowed.has(p.persona))) throw expected(MSG.forbidden, 403);
    const shares = people.map((p): { toUser: string; body: SheetShareBody } => {
      const tab = sheet.body.pestanas.find((t) => t.gid === p.gid);
      if (!tab) throw expected("Esa pestaña ya no está en la hoja.", 400);
      return { toUser: p.persona, body: { archivo: sheet.body.archivo, titulo: sheet.body.titulo, pestana: { ...tab, encabezado: p.encabezado }, limite: p.limite, ...(sheet.body.excel ? { excel: true } : {}) } };
    });
    await store.setSheetShares(user.id, id, [...shares, ...planShares(sheet.body)]);
    await store.audit(user.id, "sheets.shares", `${shares.length} personas`);
  }

  // ---------------------------------------------------------------------------------------------- plan del área
  /** Lo que comparte el plan: a cada persona, su pestaña completa, con el formato. */
  const planShares = (body: SheetBody): Array<{ toUser: string; body: SheetShareBody }> =>
    (body.plan?.personas ?? []).flatMap((p) => {
      const tab = body.pestanas.find((t) => t.gid === p.gid);
      return tab ? [{ toUser: p.persona, body: { archivo: body.archivo, titulo: body.titulo, pestana: { ...tab, encabezado: body.plan!.formato.encabezado }, limite: { tipo: "todo" as const }, plan: body.plan!.formato, ...(body.excel ? { excel: true } : {}) } }] : [];
    }).filter((x) => x.toUser);
  async function syncPlanShares(user: UserRow, id: string, body: SheetBody) {
    const others = (await store.sheetShares(user.id)).filter((x) => x.fromUser === user.id && x.sheetId === id && !x.body.plan).map((x) => ({ toUser: x.toUser, body: x.body }));
    // El líder no se comparte a sí mismo: su pestaña ya es suya.
    await store.setSheetShares(user.id, id, [...others, ...planShares(body).filter((x) => x.toUser !== user.id)]);
  }
  /** Solo el líder (o un admin) y solo en una hoja suya. */
  async function leaderSheet(user: UserRow, id: string) {
    if (!leadsTeam(user.role)) throw expected("El plan del área lo configura el líder.", 403);
    const s = (await store.sheets(user.id)).find((x) => x.id === id);
    if (!s) throw expected(MSG.sheetNotFound, 404);
    return s;
  }
  /** Pestañas con sus primeras filas, leídas ahora. */
  const liveInfo = async (user: UserRow, body: SheetBody) => (body.excel ? excel.info(user, body.archivo) : PuenteSchemas.hojaInfo.parse(await puente.ask(user, "hoja_info", { archivo: body.archivo })));

  /** Propone el formato desde la pestaña modelo. */
  async function suggestPlan(user: UserRow, id: string, gid: number): Promise<PlanSuggestion> {
    const s = await leaderSheet(user, id);
    const tab = (await liveInfo(user, s.body)).pestanas.find((p) => p.gid === gid);
    if (!tab) throw expected("Esa pestaña ya no está en la hoja.", 404);
    return suggestFrom(tab.muestra, gid, todayYmd(new Date()));
  }

  async function setPlan(user: UserRow, id: string, formato: PlanFormat | null): Promise<SheetView> {
    const s = await leaderSheet(user, id);
    if (formato && !s.body.pestanas.some((p) => p.gid === formato.modelo)) throw expected("Esa pestaña modelo ya no está en la hoja: vuelve a vincularla.", 400);
    const others = (await store.sheets(user.id)).find((x) => x.id !== id && x.body.plan);
    if (formato && others) throw expected(`«${others.body.titulo}» ya es la hoja del plan de tu área: quítale el plan antes de usar otra.`, 409);
    const { plan: _old, ...rest } = s.body;
    const body: SheetBody = formato ? { ...rest, plan: { formato, personas: s.body.plan?.personas ?? [] } } : rest;
    await store.saveSheet(user.id, id, body);
    await syncPlanShares(user, id, body);
    await store.audit(user.id, "sheets.plan", formato ? "formato" : "quitado");
    return (await view(user)).hojas.find((h) => h.id === id)!;
  }

  /** Crear (desde la pestaña modelo), renombrar o borrar una pestaña del plan. Solo el líder; el cambio lo hace su Google. */
  async function planTab(user: UserRow, id: string, a: PlanTabAction): Promise<SheetView> {
    const s = await leaderSheet(user, id);
    const plan = s.body.plan;
    if (!plan) throw expected("Primero define el formato del plan.", 409);
    const why = await puente.ready(user);
    if (why) throw expected(why, 409);
    const tabs = s.body.pestanas;
    const tab = a.accion === "crear" ? null : tabs.find((t) => t.gid === a.gid);
    if (a.accion !== "crear" && !tab) throw expected("Esa pestaña ya no está en la hoja.", 404);
    if (a.accion !== "borrar" && tabs.some((t) => t.gid !== tab?.gid && plainName(t.nombre) === plainName(a.nombre))) throw expected(`Ya hay una pestaña «${a.nombre}».`, 409);
    let personas = plan.personas;
    if (a.accion === "crear") {
      if (a.persona !== user.id && !(await team(user)).some((u) => u.id === a.persona)) throw expected(MSG.forbidden, 403);
      const has = personas.find((p) => p.persona === a.persona && tabs.some((t) => t.gid === p.gid));
      if (has) throw expected(`Esa persona ya tiene su pestaña «${tabs.find((t) => t.gid === has.gid)!.nombre}».`, 409);
    }
    if (a.accion === "borrar" && a.gid === plan.formato.modelo) throw expected("La pestaña modelo no se borra: es de la que salen las demás.", 409);
    const op = a.accion === "crear" ? { accion: "copiar" as const, modelo: plan.formato.modelo, antes: tabs.find((t) => t.gid === plan.formato.modelo)?.nombre ?? "", nombre: a.nombre } : a.accion === "renombrar" ? { accion: "renombrar" as const, gid: a.gid, antes: tab!.nombre, nombre: a.nombre } : { accion: "borrar" as const, gid: a.gid, antes: tab!.nombre };
    const done = await tabOp(user, s.body, op);
    if (a.accion === "crear") personas = [...personas.filter((p) => p.persona !== a.persona), { persona: a.persona, gid: done.gid }];
    if (a.accion === "borrar") personas = personas.filter((p) => p.gid !== a.gid);
    // Las pestañas como quedaron, leídas otra vez.
    const info = await liveInfo(user, s.body);
    const pestanas = info.pestanas.map((p) => {
      const was = tabs.find((t) => t.gid === p.gid);
      const encabezado = was?.encabezado || headerRow(p.muestra);
      return { gid: p.gid, nombre: p.nombre, encabezado, columnas: encabezado ? (p.muestra[encabezado - 1] ?? []) : [], filas: p.filas };
    });
    const body: SheetBody = { ...s.body, pestanas, plan: { ...plan, personas: personas.filter((p) => pestanas.some((t) => t.gid === p.gid)) } };
    await store.saveSheet(user.id, id, body);
    await syncPlanShares(user, id, body);
    await store.audit(user.id, "sheets.plan.tab", a.accion);
    return (await view(user)).hojas.find((h) => h.id === id)!;
  }

  type TabOp = { accion: "copiar"; modelo: number; antes: string; nombre: string } | { accion: "renombrar"; gid: number; antes: string; nombre: string } | { accion: "borrar"; gid: number; antes: string };
  async function tabOp(user: UserRow, body: SheetBody, op: TabOp): Promise<{ gid: number; nombre: string }> {
    if (body.excel) return excel.tabs(user, body.archivo, op);
    try {
      return PuenteSchemas.pestana.parse(await puente.ask(user, "hoja_leer", { op: "pestana_cambiar", archivo: body.archivo, ...op }));
    } catch (e) {
      throw /versión anterior/.test((e as Error).message) ? expected(NEW_BRIDGE, 409) : e;
    }
  }

  /** La pestaña de la persona en el plan del área, completa, con su formato. null: aún no tiene. */
  async function planOf(user: UserRow, signal?: AbortSignal): Promise<{ hoja: string; archivo: string; titulo: string; pestana: string; gid: number; formato: PlanFormat; titulos: string[]; filas: SheetReadRow[] } | null> {
    for (const s of await access(user)) {
      const tab = s.pestanas.find((t) => t.plan);
      if (!tab) continue;
      const r = await load(user, s, tab, { desde: tab.encabezado + 1, cantidad: 500 }, signal);
      return { hoja: s.id, archivo: s.archivo, titulo: r.titulo, pestana: r.pestana, gid: tab.gid, formato: tab.plan!, titulos: r.encabezados, filas: r.filas.filter((x): x is SheetReadRow => "h" in x) };
    }
    return null;
  }

  const DONE = { hecha: "Aplicado", cambio: "No se aplicó: la hoja cambió", rechazada: "No se aplicó", incierta: "Sin confirmar", vencida: "No se aplicó a tiempo", pendiente: "En cola", entregada: "Aplicando", propuesta: "Propuesta", fallida: "No se pudo" } as const;
  const changeView = (t: GoogleTaskRow): SheetChange => {
    const b = t.body as Change;
    const verificado = Array.isArray(t.result?.verificado) ? (t.result.verificado as string[]) : undefined;
    return { id: t.id, hoja: b.hoja, pestana: b.pestana, estado: DONE[t.status], detalle: b.resumen, ...(t.result?.motivo ? { motivo: String(t.result.motivo) } : {}), creado: t.createdAt, deshacer: t.status === "hecha" && !b.borrar?.length, porConfirmar: t.status === "incierta", ...(verificado ? { verificado } : {}) };
  };
  const changes = async (user: UserRow, limit = 10) => (await store.googleTasks(user.id, { kind: "hoja_aplicar", status: ["pendiente", "entregada", "hecha", "cambio", "rechazada", "incierta", "vencida"], limit })).map(changeView);

  async function view(user: UserRow): Promise<SheetsView> {
    const [all, shares, mates, cambios, st] = await Promise.all([access(user), store.sheetShares(user.id), team(user), changes(user), puente.status(user)]);
    const names = new Map([...mates, user].map((u) => [u.id, nameOf(u)]));
    const planOf = (s: Access): SheetView["plan"] => {
      if (s.planDe) return { formato: s.planDe.formato, personas: s.planDe.personas.map((p) => ({ persona: p.persona, nombre: names.get(p.persona) ?? "Ya no está en tu equipo", gid: p.gid, pestana: s.pestanas.find((t) => t.gid === p.gid)?.nombre ?? "Ya no está en la hoja" })) };
      const t = s.pestanas.find((x) => x.plan);
      return t ? { formato: t.plan!, suya: { gid: t.gid, pestana: t.nombre } } : undefined;
    };
    return {
      hojas: all.map((s) => ({
        id: s.id,
        titulo: s.titulo,
        enlace: `https://docs.google.com/spreadsheets/d/${s.archivo}/edit${s.excel ? "?rtpof=true" : ""}`,
        ...(s.excel ? { excel: true } : {}),
        pestanas: s.pestanas.map(({ plan: _p, ...t }) => t),
        ...(planOf(s) ? { plan: planOf(s) } : {}),
        // Las pestañas del plan se comparten solas: aquí van las que el líder compartió a mano.
        ...(s.de ? { de: s.de } : { personas: shares.filter((x) => x.sheetId === s.id && x.fromUser === user.id && !x.body.plan).map((x) => ({ persona: x.toUser, nombre: names.get(x.toUser) ?? "Ya no está en tu equipo", gid: x.body.pestana.gid, limite: x.body.limite })) }),
      })),
      cambios,
      equipo: mates.map((u) => ({ id: u.id, nombre: nameOf(u) })),
      conectado: st.conectado,
    };
  }

  /** Filas en vivo: de Google por el puente o, si es un Excel de Drive, del archivo (`md5`: la versión que se leyó). */
  const load = async (user: UserRow, sheet: Access, tab: Access["pestanas"][number], what: { filas?: number[]; buscar?: string; desde?: number; cantidad?: number }, signal?: AbortSignal): Promise<SheetRead & { md5?: string }> =>
    sheet.excel ? excel.read(user, sheet.archivo, tab, what, signal) : PuenteSchemas.hojaLeer.parse(await puente.ask(user, "hoja_leer", { archivo: sheet.archivo, gid: tab.gid, encabezado: tab.encabezado, limite: tab.limite, ...what }, signal));

  /** Filas de una pestaña, compactas: número de fila y, por letra de columna, lo que se ve en cada celda. */
  async function read(user: UserRow, q: { hoja: string; pestana?: string; buscar?: string; desde?: number; cantidad?: number }, signal?: AbortSignal) {
    const { sheet, tab } = await find(user, q.hoja, q.pestana);
    const r = await load(user, sheet, tab, { buscar: q.buscar ?? "", desde: q.desde ?? 1, cantidad: Math.min(200, q.cantidad ?? 60) }, signal);
    const rows = r.filas.filter((x): x is SheetReadRow => "h" in x);
    const shape = shapeOf(r, tab.encabezado);
    const byLetter = (titles: string[]): Record<string, string> => Object.fromEntries(titles.flatMap((h, i) => (h.trim() ? [[columnName(i + 1), h]] : [])));
    return {
      hoja: r.titulo,
      pestana: r.pestana,
      ...(tab.limite.tipo === "filas" ? { soloFilasDe: `${tab.limite.columna} = ${tab.limite.valor}` } : {}),
      columnas: byLetter(r.encabezados),
      ...(shape.titulos !== r.encabezados ? { columnasConGrupo: byLetter(shape.titulos) } : {}),
      filas: rows.map((x) => ({ fila: x.n, ...Object.fromEntries(x.v.flatMap((v, i) => (v === "" && !x.f[i + 1] ? [] : [[columnName(i + 1), x.t[i + 1] ?? v]]))), ...(Object.keys(x.f).length ? { conFormula: Object.keys(x.f).map((c) => columnName(Number(c))) } : {}), ...(describe(x, shape) ? { formato: describe(x, shape) } : {}) })),
      ...shapeNotes(shape),
      ultimaFila: r.ultima,
      ...(r.hayMas ? { hayMas: `Sigue desde la fila ${rows.at(-1)!.n + 1}.` } : {}),
    };
  }

  /** Vista previa: lee las celdas en vivo, revisa los límites y guarda la propuesta. No escribe nada. */
  /**
   * `verificar`: celdas que deben decir algo para que el cambio valga (como «A12 = Task 598070»): se comprueban en la vista previa y su
   * fila debe seguir igual al aplicar.
   */
  async function prepare(user: UserRow, q: { hoja: string; pestana?: string; cambios: CellInput[]; formulas?: boolean; deshace?: string; verificar?: Array<{ celda: string; valor: unknown }>; insertar?: PlanInsert[]; borrar?: number[]; estilos?: CellStyle[]; /** Lo que se dice de las filas nuevas, borradas o con otro formato. */ lineas?: string[]; notas?: string[]; /** Lo ya leído para armar el cambio. */ leida?: SheetRead & { md5?: string } }, signal?: AbortSignal): Promise<SheetPreview> {
    const { sheet, tab } = await find(user, q.hoja, q.pestana);
    const insertar = q.insertar ?? [], borrar = q.borrar ?? [], estilos = q.estilos ?? [];
    const structure = insertar.length + borrar.length + estilos.length > 0;
    if (!q.cambios.length && !structure) throw expected("No hay celdas para cambiar.", 400);
    const version = structure && !sheet.excel ? ((await store.bridge(user.id))?.body.version ?? 0) : Infinity;
    if (insertar.length && version < PLAN_BRIDGE) throw expected(NEW_BRIDGE, 409);
    if ((borrar.length || estilos.length || insertar.some((x) => x.filas.some((y) => Object.keys(y.estilos ?? {}).length))) && version < SHAPE_BRIDGE) throw expected(OLD_SHAPE, 409);
    const cells = new Map<string, { f: number; c: number; input: CellInput }>();
    for (const x of q.cambios) {
      const at = parseCell(String(x.celda ?? ""));
      if (!at) throw expected(`«${String(x.celda).slice(0, 20)}» no es una celda. Usa la letra de la columna y el número de la fila, como D12.`, 400);
      cells.set(`${at.f}:${at.c}`, { ...at, input: x });
    }
    if (cells.size > (sheet.excel && q.cambios.some((x) => x.auto) ? PUENTE.maxCells * 10 : PUENTE.maxCells)) throw expected(`Son ${cells.size} celdas: cambia hasta ${PUENTE.maxCells} a la vez.`, 400);
    const list = [...cells.values()].sort((a, b) => a.f - b.f || a.c - b.c);
    const checks = (q.verificar ?? []).slice(0, 50).map((v) => {
      const at = parseCell(String(v.celda ?? ""));
      if (!at || v.valor === undefined || v.valor === null) throw expected(`Para verificar, di la celda (como A12) y lo que debe decir.`, 400);
      return { ...at, valor: String(v.valor).slice(0, 300) };
    });
    const anchors = insertar.flatMap((x) => [x.despues, x.despues + 1, ...x.filas.map((y) => y.como)]).concat(borrar, estilos.map((x) => x.f)).filter((f) => f > 0);
    const file = fileInfo(user, sheet.archivo, signal);
    const r = q.leida ?? await load(user, sheet, tab, { filas: [...new Set([...list.map((x) => x.f), ...checks.map((x) => x.f), ...anchors])] }, signal);
    const rows = new Map(r.filas.map((x) => [x.n, x]));
    const titles = titlesOf(r);
    const header = (c: number) => titles[c - 1]?.trim() ?? "";
    const { limite } = tab;
    // Compartida solo para ver o con celdas protegidas: se dice antes de mostrar una tarjeta que no se podría cumplir.
    const info = await file;
    if (info && !info.puedeEditar) throw expected(`${cannot(info, "editarlo")} Pide permiso de edición a quien lo compartió, o haz el cambio en una copia tuya.`, 403);
    const inside = (z: { f: number; c: number; h: number; w: number }, f: number, c: number) => f >= z.f && f < z.f + z.h && c >= z.c && c < z.c + z.w;
    const gone = r.protegidas?.length && borrar.length ? borrar.filter((f) => r.protegidas!.some((z) => f >= z.f && f < z.f + z.h)) : [];
    if (gone.length) throw expected(`En «${r.pestana}» la fila ${gone[0]} tiene celdas protegidas: solo la borra quien autorizó el dueño de la hoja${info?.dueno ? ` (${info.dueno})` : ""}.`, 403);
    const closed = [...list, ...estilos].filter((x) => r.protegidas?.some((z) => inside(z, x.f, x.c) && !z.libres.some((l) => inside(l, x.f, x.c)))).map((x) => `${columnName(x.c)}${x.f}`);
    if (closed.length) throw expected(`En «${r.pestana}» ${closed.length === 1 ? `la celda ${closed[0]} está protegida` : `las celdas ${closed.slice(0, 10).join(", ")} están protegidas`}: solo las cambia quien autorizó el dueño de la hoja${info?.dueno ? ` (${info.dueno})` : ""}.`, 403);
    for (const v of checks) {
      const row = rows.get(v.f);
      const a1 = `${columnName(v.c)}${v.f}`;
      if (!row || "ajena" in row) throw expected(`La fila ${v.f} no es tuya: no se puede verificar ${a1}.`, 403);
      const raw = row.v[v.c - 1] ?? "";
      const seen = row.t[v.c] ?? (typeof raw === "object" ? raw.fecha : String(raw));
      if (!expectedIn(seen === "" && raw === "" ? undefined : { v: raw, t: seen }, v.valor)) throw expected(`${a1} dice «${seen || "nada"}», no «${v.valor}». No se preparó el cambio: revisa que sea la fila correcta.`, 409);
    }
    const key = limite.tipo === "filas" ? r.encabezados.findIndex((h) => plain(h) === plain(limite.columna)) + 1 : 0;
    const avisos: string[] = [], resumen: string[] = [], celdas: Cell[] = [];
    for (const { f, c, input } of list) {
      const a1 = `${columnName(c)}${f}`;
      const row = rows.get(f);
      if (f <= tab.encabezado) throw expected(`${a1} es parte de los títulos de la pestaña y no se cambia.`, 403);
      if (!row || f > r.maxima || c > r.columnas) throw expected(`La celda ${a1} no existe en la pestaña.`, 400);
      if ("ajena" in row) throw expected(`La fila ${f} no es tuya: solo puedes cambiar las de ${limite.tipo === "filas" ? `«${limite.columna}» = ${limite.valor}` : "tu pestaña"}.`, 403);
      const empty = row.v.every((v) => v === "");
      if (limite.tipo === "filas" && empty && !list.some((x) => x.f === f && x.c === key && plain(String(x.input.exacto?.valor ?? x.input.valor ?? "")) === plain(limite.valor))) throw expected(`La fila ${f} está vacía: para usarla, pon también «${limite.columna}» = ${limite.valor} en ella.`, 403);
      if (row.m[c]) throw expected(`La celda ${a1} está combinada (${row.m[c]}): el valor va en la primera, ${row.m[c].split(":")[0]}.`, 400);
      const value = row.v[c - 1] ?? "";
      const antes: Cell["antes"] = { tipo: typeOf(value), valor: value, ...(row.f[c] ? { formula: row.f[c] } : {}) };
      const isFormula = typeof input.formula === "string" && input.formula.trim() !== "";
      if (typeof input.valor === "string" && input.valor.trim().startsWith("=") && !isFormula) throw expected(`${a1}: para escribir una fórmula usa «formula» y solo si la persona la pidió.`, 400);
      if ((antes.formula || isFormula) && !q.formulas && !input.auto) throw expected(`${a1} tiene una fórmula (${antes.formula ?? input.formula}). Solo se cambia si la persona lo pide.`, 409);
      const despues: CellValue = isFormula ? { tipo: "formula", valor: localFormula(normalizeFormula(input.formula!), r.idioma) } : (input.exacto ?? valueOf(input.valor));
      if (!antes.formula && JSON.stringify(antes.valor) === JSON.stringify(despues.valor) && despues.tipo !== "formula") continue;
      if (input.auto) {
        celdas.push({ f, c, antes, despues, ...(despues.tipo === "formula" ? { copiada: true as const } : {}) });
        continue;
      }
      if (antes.formula || isFormula) avisos.push(`${a1}: ${antes.formula ? "se reemplaza una fórmula" : "se escribe una fórmula"}.`);
      celdas.push({ f, c, antes, despues });
      const who = row.v.map((v, i) => (i + 1 === c ? "" : (row.t[i + 1] ?? (typeof v === "string" ? v : "")))).find((v) => v.trim());
      resumen.push(`${a1}${header(c) ? ` · ${header(c)}` : ""}${who ? ` · ${who.slice(0, 60)}` : ""}: ${show(antes, row.t[c] ?? (antes.formula ? String(value) : undefined))} → ${despues.tipo === "formula" ? String(despues.valor) : show(despues)}${input.nota ? ` (${input.nota})` : ""}`);
    }
    resumen.push(...(q.lineas ?? []));
    avisos.push(...(q.notas ?? []));
    for (const x of insertar) {
      for (const n of [x.despues, ...x.filas.map((y) => y.como)]) {
        const row = rows.get(n);
        if ((n <= tab.encabezado && !(q.lineas && n === tab.encabezado)) || (n > tab.encabezado && (!row || "ajena" in row))) throw expected(`La fila ${n} no es tuya: no se agregan filas ahí.`, 403);
      }
      if (q.lineas) continue;
      const lines = x.filas.map((y) => newRowLine(y, titles));
      resumen.push(`${x.filas.length === 1 ? "Fila nueva" : `${x.filas.length} filas nuevas`} después de la ${x.despues}, con el formato y las fórmulas de la ${[...new Set(x.filas.map((y) => y.como))].join(" y la ")}: ${lines.join(" | ")}`);
    }
    for (const f of [...borrar, ...estilos.map((x) => x.f)]) {
      const row = rows.get(f);
      if (row && "ajena" in row) throw expected(`La fila ${f} no es tuya: no se borra ni se le cambia el formato.`, 403);
    }
    // Una celda combinada con otra fila quedaría a medias.
    for (const f of borrar) {
      const row = rows.get(f) as SheetReadRow | undefined;
      const half = Object.values(row?.m ?? {}).find((ref) => {
        const [a, b] = ref.split(":").map((x) => parseCell(x));
        return a && b && Array.from({ length: b.f - a.f + 1 }, (_, i) => a.f + i).some((n) => !borrar.includes(n));
      });
      if (half) throw expected(`La fila ${f} tiene celdas combinadas con otra (${half}): borra todas las del grupo o sepáralas antes en la hoja.`, 409);
    }
    if (!celdas.length && !structure) throw expected("La hoja ya tiene esos valores: no hay nada que cambiar.", 409);
    const de = info && ownerOf(info);
    if (de) avisos.push(`La hoja ${de}; el cambio lo ven quienes la tienen compartida.`);
    // Una hoja que vinculó el chat por su enlace: si no es de la persona, la ve gente de fuera o no se sabe, se pregunta en cualquier modo.
    const why = de ? `La hoja ${de}.` : !info?.acceso ? "No se sabe con quién está compartida la hoja." : seenOutside(info.acceso, user.email ?? "") ? "La ve gente de fuera de tu empresa." : undefined;
    const typed = [...celdas.flatMap((x) => (x.despues.tipo === "formula" && !x.copiada && x.despues.valor !== x.antes.formula ? [String(x.despues.valor)] : [])), ...insertar.flatMap((x) => x.filas.flatMap((y) => (y.pedidas ?? []).map((c) => y.formulas[c] ?? "")))];
    const outside = typed.some((f) => OUTSIDE.test(f));
    if (outside) avisos.push("La fórmula se conecta con otro sitio o archivo: puede traer datos de afuera o enviar los de la hoja.");
    const siempre = outside ? "Escribe una fórmula que se conecta con otro sitio o archivo." : borrar.length ? "Borra filas de la hoja." : insertar.length && q.lineas ? "Agrega filas a la hoja." : sheet.sola ? why : undefined;
    if (limite.tipo === "filas" && insertar.some((x) => x.filas.some((y) => y.formulas[key] !== undefined || plain(String(y.valores[key]?.valor ?? "")) !== plain(limite.valor)))) throw expected(`Solo puedes agregar filas con «${limite.columna}» = ${limite.valor}.`, 403);
    const used = (pick: (x: Cell) => number) => [...new Set(celdas.map(pick))];
    const columns = [...new Set([...used((x) => x.c), ...insertar.flatMap((x) => x.filas.flatMap((y) => Object.keys(y.valores).map(Number)))])].sort((a, b) => a - b);
    const change: Change = {
      archivo: sheet.archivo, gid: tab.gid, encabezado: tab.encabezado, limite, celdas, formulas: Boolean(q.formulas) || celdas.some((x) => x.despues.tipo === "formula" || Boolean(x.antes.formula)),
      huellas: Object.fromEntries([...new Set([...used((x) => x.f), ...checks.map((x) => x.f), ...anchors])].flatMap((f) => (rows.get(f) && "h" in rows.get(f)! ? [[f, (rows.get(f) as SheetReadRow).h]] : []))),
      ...(checks.length ? { verificar: checks } : {}),
      ...(r.md5 ? { excel: { md5: r.md5 } } : {}),
      titulos: Object.fromEntries(tab.encabezado ? columns.map((c) => [c, r.encabezados[c - 1] ?? ""]) : []),
      ...(titles !== r.encabezados && columns.length ? { arriba: Object.fromEntries(columns.map((c) => [c, r.arriba?.[c - 1] ?? ""])) } : {}),
      hoja: r.titulo, pestana: r.pestana, resumen, avisos, ...(q.deshace ? { deshace: q.deshace } : {}),
      ...(insertar.length ? { insertar } : {}),
      ...(borrar.length ? { borrar } : {}),
      ...(estilos.length ? { estilos } : {}),
    };
    if (sheet.excel && structure && q.lineas) {
      const problem = await excel.rehearse(user, change);
      if (problem) throw expected(problem, 409);
    }
    const id = await store.addGoogleTask(user.id, "hoja_aplicar", "propuesta", change);
    return { id, snapshotHash: hashOf(change), resumen: [`${sheet.excel ? "Excel en Drive" : "Hoja"} «${r.titulo}», pestaña «${r.pestana}»`, ...resumen, ...checks.map((v) => `Comprobado: ${columnName(v.c)}${v.f} dice «${v.valor}»`)], avisos: [...avisos, ...(sheet.excel ? ["Se guarda como versión nueva del mismo archivo en Drive; antes y después se compara celda por celda."] : [])], ...(siempre ? { siempre } : {}) };
  }

  /**
   * Vista previa de lo que pide el asistente, con la forma que ya tiene la hoja: valores con el tipo de su columna, filas nuevas con el
   * formato y las fórmulas de la que más se les parece, el color que lleva cada valor, filas que se borran y formato.
   */
  async function prepareShaped(user: UserRow, q: ShapeAsk & { hoja: string; pestana?: string; verificar?: Array<{ celda: string; valor: unknown }> }, signal?: AbortSignal): Promise<SheetPreview> {
    if (!q.cambios.length && !q.insertar?.length && !q.borrar?.length && !q.formato?.length) throw expected("No hay nada para cambiar.", 400);
    const { sheet, tab } = await find(user, q.hoja, q.pestana);
    const rowsIn = (s: unknown) => [...String(s ?? "").matchAll(/\d+/g)].map((m) => Number(m[0]));
    const points = [...q.cambios.map((x) => parseCell(String(x.celda ?? ""))?.f ?? 0), ...(q.verificar ?? []).map((x) => parseCell(String(x.celda ?? ""))?.f ?? 0), ...(q.borrar ?? []).map(Number), ...(q.insertar ?? []).flatMap((x) => [x.antes ?? 0, x.despues ?? 0, ...x.filas.map((y) => y.como ?? 0)]), ...(q.formato ?? []).flatMap((x) => [...rowsIn(x.celdas), ...rowsIn(x.como)])].filter((n) => Number.isInteger(n) && n > 0);
    // Sin decir dónde van las filas nuevas, van al final: hay que saber cuál es.
    const open = (q.insertar ?? []).some((x) => x.antes === undefined && x.despues === undefined);
    if (open || !points.length) points.push(Math.max(1, (await load(user, sheet, tab, { filas: [] }, signal)).ultima));
    const want = new Set(points);
    for (let d = 1; d <= 400 && want.size < 480; d++) for (const p of [Math.min(...points) - d, Math.max(...points) + (d <= 60 ? d : 0)]) if (p > tab.encabezado) want.add(p);
    for (let n = Math.min(...points); n < Math.max(...points) && want.size < 480; n++) want.add(n);
    const r = await load(user, sheet, tab, { filas: [...want].slice(0, 500) }, signal);
    const s = shapeOf(r, tab.encabezado);
    const { limite } = tab;
    const key = limite.tipo === "filas" ? r.encabezados.findIndex((h) => plain(h) === plain(limite.columna)) + 1 : 0;
    const x = arrange(q, s, valueOf, { encabezado: tab.encabezado, formula: (f) => localFormula(normalizeFormula(f), r.idioma), ...(key && limite.tipo === "filas" ? { clave: { c: key, valor: limite.valor } } : {}) });
    const structure = x.insertar.length + x.borrar.length + x.estilos.length + x.lineas.length > 0;
    return prepare(user, { hoja: q.hoja, pestana: q.pestana, cambios: x.cambios, formulas: q.formulas, verificar: q.verificar, insertar: x.insertar, borrar: x.borrar, estilos: x.estilos, ...(structure ? { lineas: x.lineas } : {}), notas: x.avisos, leida: r }, signal);
  }

  /** Qué puede hacer la persona con el archivo, de quién es y quién lo ve. undefined: no se pudo saber (un puente anterior o sin Drive). */
  const fileInfo = (user: UserRow, archivo: string, signal?: AbortSignal): Promise<DriveFile | undefined> =>
    puente.ask(user, "hoja_leer", { op: "drive_info", archivo, ruta: true }, signal).then((v) => DriveSchemas.archivo.parse(v)).catch(() => undefined);

  /**
   * Vista previa de filas nuevas al final de una pestaña: cada una, columna (letra o título) por valor. En una pestaña compartida por
   * filas, la fila nueva lleva el nombre de la persona en la columna que dice de quién es. No escribe nada.
   */
  async function prepareAppend(user: UserRow, q: { hoja: string; pestana?: string; filas: Array<Array<{ columna: string; valor: string }>> }, signal?: AbortSignal): Promise<SheetPreview> {
    const { sheet, tab } = await find(user, q.hoja, q.pestana);
    const r = await load(user, sheet, tab, { filas: [] }, signal);
    const letter = (name: string) => {
      const i = r.encabezados.findIndex((t) => plain(t) === plain(name));
      if (i >= 0) return columnName(i + 1);
      if (/^[A-Z]{1,3}$/i.test(name.trim())) return name.trim().toUpperCase();
      throw expected(`La pestaña «${r.pestana}» no tiene una columna «${name}». Las que hay: ${r.encabezados.filter((t) => t.trim()).join(", ")}.`, 409);
    };
    const first = Math.max(r.ultima, tab.encabezado) + 1;
    if (first + q.filas.length - 1 > r.maxima) throw expected(`La pestaña «${r.pestana}» no tiene filas libres al final: agrégale filas en Google y vuelve a intentar.`, 409);
    const cambios: CellInput[] = q.filas.flatMap((fila, i) => {
      const cells = new Map(fila.map((x) => [letter(x.columna), x.valor]));
      if (tab.limite.tipo === "filas") cells.set(letter(tab.limite.columna), tab.limite.valor);
      return [...cells].map(([c, valor]) => ({ celda: `${c}${first + i}`, valor }));
    });
    return prepare(user, { hoja: sheet.id, pestana: tab.nombre, cambios }, signal);
  }

  /** Una pestaña nueva copiada de otra, en una hoja que la persona vinculó (no en una que le compartieron). */
  async function copyTab(user: UserRow, q: { hoja: string; modelo: string; nombre: string }): Promise<{ hoja: string; nombre: string }> {
    const { sheet, tab } = await find(user, q.hoja, q.modelo);
    const own = (await store.sheets(user.id)).find((x) => x.id === sheet.id);
    if (!own || sheet.de) throw expected(`«${sheet.titulo}» te la compartieron: las pestañas nuevas las crea quien la vinculó.`, 403);
    const nombre = q.nombre.replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
    if (!nombre) throw expected("Di el nombre de la pestaña nueva.", 400);
    if (own.body.pestanas.some((t) => plainName(t.nombre) === plainName(nombre))) throw expected(`Ya hay una pestaña «${nombre}» en «${sheet.titulo}».`, 409);
    const why = await puente.ready(user);
    if (why) throw expected(why, 409);
    const done = await tabOp(user, own.body, { accion: "copiar", modelo: tab.gid, antes: tab.nombre, nombre });
    const info = await liveInfo(user, own.body);
    const pestanas = info.pestanas.map((p) => {
      const was = own.body.pestanas.find((t) => t.gid === p.gid);
      const encabezado = was?.encabezado || (p.gid === done.gid ? tab.encabezado : headerRow(p.muestra));
      return { gid: p.gid, nombre: p.nombre, encabezado, columnas: encabezado ? (p.muestra[encabezado - 1] ?? []) : [], filas: p.filas };
    });
    await store.saveSheet(user.id, own.id, { ...own.body, pestanas });
    await store.audit(user.id, "sheets.tab.copy", "ok");
    return { hoja: sheet.titulo, nombre: done.nombre };
  }
  /** Vista previa para deshacer un cambio aplicado: solo si las celdas siguen como quedaron. */
  async function prepareUndo(user: UserRow, id: string, signal?: AbortSignal): Promise<SheetPreview> {
    const t = await store.googleTask(user.id, id);
    if (!t || t.kind !== "hoja_aplicar" || t.status !== "hecha") throw expected("Ese cambio no existe o no se aplicó.", 404);
    const b = t.body as Change;
    if (b.borrar?.length) throw expected("Unas filas borradas se recuperan en la hoja: Archivo › Historial de versiones.", 409);
    if (b.insertar?.length || b.estilos?.length) return undoShaped(user, id, b, signal);
    const p = await prepare(user, { hoja: `https://docs.google.com/spreadsheets/d/${b.archivo}/edit`, pestana: b.pestana, deshace: id, formulas: b.formulas, cambios: b.celdas.map((x) => ({ celda: `${columnName(x.c)}${x.f}`, ...(x.antes.formula ? { formula: x.antes.formula } : { exacto: { tipo: x.antes.tipo, valor: x.antes.valor } }) })) }, signal);
    const now = (await store.googleTask(user.id, p.id))!.body as Change;
    const moved = b.celdas.filter((x) => x.despues.tipo !== "formula" && !now.celdas.some((y) => y.f === x.f && y.c === x.c && JSON.stringify(y.antes.valor) === JSON.stringify(x.despues.valor)));
    if (moved.length) throw expected(`Después de ese cambio alguien modificó ${moved.map((x) => `${columnName(x.c)}${x.f}`).slice(0, 5).join(", ")}: no se deshace para no borrar ese trabajo.`, 409);
    return p;
  }

  /** Deshacer filas nuevas o formato: se borran las que siguen como quedaron, y las celdas y sus colores vuelven a lo que había. */
  async function undoShaped(user: UserRow, id: string, b: Change, signal?: AbortSignal): Promise<SheetPreview> {
    const hoja = `https://docs.google.com/spreadsheets/d/${b.archivo}/edit`;
    const { sheet, tab } = await find(user, hoja, b.pestana);
    const ins = b.insertar ?? [];
    const now = (f: number) => f + ins.reduce((n, x) => n + (x.despues < f ? x.filas.length : 0), 0);
    const added = ins.flatMap((x, k) => {
      const above = ins.slice(k + 1).reduce((n, y) => n + y.filas.length, 0);
      return x.filas.map((row, i) => ({ n: x.despues + 1 + above + i, row }));
    });
    const r = await load(user, sheet, tab, { filas: [...new Set([...added.map((x) => x.n), ...b.celdas.map((x) => now(x.f)), ...(b.estilos ?? []).map((x) => now(x.f))])] }, signal);
    const rows = new Map(r.filas.map((x) => [x.n, x]));
    const at = (f: number, c: number) => {
      const row = rows.get(f);
      return row && "h" in row ? { v: row.v[c - 1] ?? "", f: row.f[c] } : { v: "" as RawValue, f: undefined };
    };
    const moved = [
      ...added.filter(({ n, row }) => {
        const line = rows.get(n);
        if (line && !("h" in line)) return true;
        const cols = new Set([...Object.keys(row.valores).map(Number), ...(line?.v ?? []).flatMap((v, i) => (v !== "" ? [i + 1] : []))]);
        return [...cols].some((c) => !at(n, c).f && JSON.stringify(at(n, c).v) !== JSON.stringify(row.valores[c]?.valor ?? ""));
      }).map((x) => `la fila ${x.n}`),
      ...b.celdas.filter((x) => (x.despues.tipo === "formula" ? !at(now(x.f), x.c).f : JSON.stringify(at(now(x.f), x.c).v) !== JSON.stringify(x.despues.valor))).map((x) => `${columnName(x.c)}${now(x.f)}`),
    ];
    if (moved.length) throw expected(`Después de ese cambio alguien modificó ${moved.slice(0, 5).join(", ")}: no se deshace para no borrar ese trabajo.`, 409);
    const formula = (f: string) => ins.reduce((x, y) => shiftFormula(x, b.pestana, { sheet: b.pestana, axis: "row", at: y.despues + 1, n: y.filas.length }, false), f);
    const cambios: CellInput[] = b.celdas.map((x) => ({ celda: `${columnName(x.c)}${now(x.f)}`, exacto: x.antes.formula ? { tipo: "formula", valor: formula(x.antes.formula) } : { tipo: x.antes.tipo, valor: x.antes.valor }, auto: true }));
    const estilos: CellStyle[] = (b.estilos ?? []).map((x) => {
      const row = rows.get(now(x.f));
      return { f: now(x.f), c: x.c, antes: (row && "h" in row && row.e?.[x.c]) || "", fondo: x.antes.replace("*", "") || null, negrita: x.antes.includes("*") };
    });
    const lineas = [
      ...(added.length ? [added.length === 1 ? `Se borra la fila ${added[0].n}, que se había agregado` : `Se borran las ${added.length} filas que se habían agregado (${added.map((x) => x.n).sort((x, y) => x - y).join(", ")})`] : []),
      ...b.celdas.map((x) => `${columnName(x.c)}${now(x.f)}: vuelve a ${show(x.antes)}`),
      ...(estilos.length ? [`Vuelve el color de ${estilos.length} ${estilos.length === 1 ? "celda" : "celdas"}`] : []),
    ];
    return prepare(user, { hoja, pestana: b.pestana, deshace: id, formulas: true, cambios, borrar: added.map((x) => x.n), estilos, lineas }, signal);
  }

  /** Aplica una propuesta permitida y espera el resultado. */
  async function apply(user: UserRow, id: string, snapshot: string): Promise<{ ok: boolean; text: string; outcome: string[]; uncertain?: boolean }> {
    const t = await store.googleTask(user.id, id);
    if (!t || t.kind !== "hoja_aplicar" || t.status !== "propuesta") return { ok: false, text: "Ese cambio ya se aplicó o ya no existe. Pide una vista previa nueva.", outcome: ["Ya no estaba vigente"] };
    const b = t.body as Change;
    if (hashOf(b) !== snapshot) return { ok: false, text: "La vista previa cambió; se canceló por seguridad. Pide una nueva.", outcome: ["No se escribió nada"] };
    // El límite de ahora, no el de cuando se propuso: el líder pudo cambiarlo.
    const tab = (await access(user)).find((s) => s.archivo === b.archivo && s.pestanas.some((p) => p.gid === b.gid && JSON.stringify(p.limite) === JSON.stringify(b.limite)));
    if (!tab) return { ok: false, text: "Ya no tienes permiso sobre esas celdas. No se escribió nada.", outcome: ["No se escribió nada"] };
    const why = await puente.ready(user);
    if (why) return { ok: false, text: `${why} No se escribió nada.`, outcome: ["No se escribió nada"] };
    if (b.excel) return applyExcel(user, t, b);
    if (!(await store.moveGoogleTask(user.id, id, "propuesta", "pendiente"))) return { ok: false, text: "Ese cambio ya se estaba aplicando.", outcome: ["Ya se estaba aplicando"] };
    puente.beAttentive(user.id);
    await store.audit(user.id, "sheets.apply", `${b.celdas.length} celdas`);
    const done = await puente.finished(user, id);
    if (!done) return { ok: false, uncertain: true, text: "El cambio quedó en la cola de Google y aún no hay respuesta. No lo repitas: mira cómo va con hojas.", outcome: ["En cola: Google aún no responde"] };
    const reason = done.result?.motivo ? String(done.result.motivo) : "";
    if (done.status === "hecha") return { ok: true, text: JSON.stringify({ ok: true, id, aplicado: b.resumen }), outcome: [`${didWhat(b)} en «${b.hoja}»`] };
    if (done.status === "incierta") return { ok: false, uncertain: true, text: `No se pudo confirmar si el cambio quedó. ${reason} Pídele a la persona que mire la hoja antes de repetirlo.`, outcome: ["Sin confirmar: mira la hoja"] };
    return { ok: false, text: `No se escribió nada. ${reason}`.trim(), outcome: [DONE[done.status], ...(reason ? [reason] : [])] };
  }

  /** Un Excel de Drive: lo lleva el servidor paso a paso (excel.ts). Si tarda más que la espera, sigue solo y queda en «Últimos cambios». */
  async function applyExcel(user: UserRow, t: GoogleTaskRow, b: Change) {
    if (!(await store.moveGoogleTask(user.id, t.id, "propuesta", "entregada"))) return { ok: false, text: "Ese cambio ya se estaba aplicando.", outcome: ["Ya se estaba aplicando"] };
    puente.beAttentive(user.id);
    await store.audit(user.id, "sheets.apply", `${b.celdas.length} celdas, Excel en Drive`);
    const work = excel
      .apply(user, b)
      .catch((): { status: "incierta"; result: Record<string, unknown> } => ({ status: "incierta", result: { motivo: "Algo falló mientras se aplicaba: mira el archivo en Drive antes de repetirlo." } }))
      .then(async (o) => {
        await store.moveGoogleTask(user.id, t.id, "entregada", o.status, o.result);
        await store.audit(user.id, "sheets.applied", o.status);
        return o;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = await Promise.race([work, new Promise<null>((r) => (timer = setTimeout(() => r(null), EXCEL_WAIT_MS)))]).finally(() => clearTimeout(timer));
    if (!done) return { ok: false, uncertain: true, text: "El archivo se está subiendo a Drive y aún no hay respuesta. No lo repitas: mira cómo va con hojas.", outcome: ["Subiendo: Google aún no responde"] };
    const reason = done.result.motivo ? String(done.result.motivo) : "";
    const verificado = (done.result.verificado as string[] | undefined) ?? [];
    const avisos = (done.result.avisos as string[] | undefined) ?? [];
    if (done.status === "hecha") return { ok: true, text: JSON.stringify({ ok: true, id: t.id, aplicado: b.resumen, verificadoEnDrive: verificado, ...(avisos.length ? { avisos } : {}) }), outcome: [`${didWhat(b)} en «${b.hoja}», comprobado en Drive`, ...verificado.slice(0, 5)] };
    if (done.status === "incierta") return { ok: false, uncertain: true, text: `No se pudo confirmar si el cambio quedó. ${reason}`, outcome: ["Sin confirmar: mira el archivo"] };
    return { ok: false, text: `${reason || "No se escribió nada."}`, outcome: [DONE[done.status], ...(reason ? [reason] : [])] };
  }

  /** Cambios sin confirmar: mientras haya, borrar los datos de la persona espera. */
  const uncertain = async (userId: string) => (await store.googleTasks(userId, { kind: "hoja_aplicar", status: ["entregada", "incierta"] })).length;

  /** La persona miró la hoja y dice si un cambio sin confirmar quedó. */
  const confirm = async (user: UserRow, id: string, quedo: boolean) => {
    if (!(await store.moveGoogleTask(user.id, id, "incierta", quedo ? "hecha" : "rechazada", { motivo: quedo ? undefined : "La persona vio que no quedó." }))) throw expected("Ese cambio ya no está por confirmar.", 409);
    await store.audit(user.id, "sheets.confirm", quedo ? "quedó" : "no quedó");
  };

  /** La hoja vinculada (o compartida) que dice `hoja`: su archivo de Drive, para vigilar sus cambios. */
  async function fileOf(user: UserRow, hoja: string): Promise<{ archivo: string; titulo: string } | null> {
    const all = await access(user);
    const id = sheetIdOf(hoja)?.id;
    const q = plain(hoja);
    const s = all.find((x) => x.id === hoja || x.archivo === id) ?? all.find((x) => plain(x.titulo) === q);
    return s ? { archivo: s.archivo, titulo: s.titulo } : null;
  }

  return { view, link, reach, confirm, setShares, read, prepare, prepareShaped, prepareAppend, copyTab, fileOf, prepareUndo, apply, changes, uncertain, suggestPlan, setPlan, planTab, planOf, remove: (user: UserRow, id: string) => store.deleteSheet(user.id, id) };
}
