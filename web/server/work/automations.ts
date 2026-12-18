/**
 * Automatizaciones: corren en el servidor a su hora (o al llegar una solicitud) con la credencial y el alcance de su
 * dueña. Ninguna escribe algo distinto de lo que muestra su propuesta:
 * - Un cambio en Azure pasa por la misma vista previa del panel. Se aplica solo si es de rutina para el modo de permiso de
 *   la persona o si ella lo autorizó al crearla (`sinPreguntar`); si no, queda esperando su permiso.
 * - Si una HU o Task elegida ya no está como cuando se programó, siempre se pregunta.
 * - Un cambio en una hoja de cálculo pasa por la vista previa del puente; sin `sinPreguntar`, en modo Normal espera permiso. Lo
 *   mismo al mantener la pestaña propia del plan del área y al crear las pestañas del plan (líder).
 * - Un pedido al asistente corre como un chat más, con sus mismos permisos; lo que deje esperando se permite desde el aviso.
 * - «Cuando cambie de estado» mira las HU y Tasks cada pocos minutos (y en seguida tras un cambio hecho desde Linky) y
 *   guarda la fase de cada una antes de correr: una misma transición no corre dos veces.
 * Cada ejecución se toma una sola vez en la base: reiniciar el servidor no la repite.
 */
import type { FastifyInstance } from "fastify";
import type { LanguageModel } from "ai";
import { ymdInTimeZone } from "../../../agent/lib/planning/dates.js";
import { holidayName } from "../../../agent/lib/ripor/holidays.js";
import { workTimeZone } from "../../../agent/lib/planning/schedule.js";
import type { AzureRow } from "../../shared/protocol.js";
import { roleCan } from "../../shared/roles.js";
import { WorkSchemas, fillItem, type Automation, type AutomationInput, type AutomationRun, type AutomationTarget, type AutomationsView, type RunStatus } from "../../shared/work.js";
import type { ApprovalPart } from "../../shared/protocol.js";
import type { Sheets } from "../puente/sheets.js";
import type { Ai } from "../ai/providers.js";
import { expected, isExpected } from "../errors.js";
import { parse } from "../http.js";
import { manageReason } from "../linky/permissions.js";
import type { Workspace } from "../linky/workspace.js";
import type { Store, UserRow } from "../store/db.js";
import type { Uso } from "../uso/index.js";
import { publicRun, type AutomationRow, type RunBody, type RunRow } from "../store/work.js";
import { azureWork, dropPlan, outcomeOf } from "./azureWork.js";
import { leaderRule } from "./leaderRule.js";
import type { Live } from "./live.js";
import type { Notices } from "./notices.js";
import type { TeamReviewService } from "../review.js";
import type { People } from "./people.js";
import type { RuleInput, Verdict } from "./requestRule.js";
import { PHASE_LABEL, inForce, nextRun, rulesText } from "./when.js";
import { planWork } from "../puente/plan.js";

/** Con más retraso que esto (Linky estuvo apagado) ya no corre sola: se avisa y la persona decide. Un recordatorio llega igual. */
const LATE_MS = 60 * 60_000;
/** Lo que espera permiso se recuerda cada tanto, en horario laboral, unas pocas veces. */
const REMIND_MS = 4 * 60 * 60_000;
const MAX_REMINDERS = 3;
const WORK_HOURS = [7, 18] as const;
const REMIND_CHECK_MS = 5 * 60_000;
/** Cada cuánto se mira si una HU o Task cambió de estado (y en seguida después de un cambio hecho desde Linky). */
const WATCH_MS = 3 * 60_000;
/** HU o Tasks por ejecución en una hoja: cada una es una búsqueda en la hoja. */
const MAX_SHEET_ITEMS = 30;
const TICK_MS = 15_000;
const MAX_PER_USER = 60;
const PARALLEL = 4;
const GONE = "Esa automatización ya no existe.";

export type AutomationDeps = {
  store: Store;
  live: Live;
  notices: Notices;
  people: People;
  ai: Ai;
  workspaceFor: (u: UserRow) => Workspace;
  /** Corre un pedido como un chat de la persona: lo que respondió y cuántos permisos dejó pendientes. */
  runChat: (user: UserRow, conversationId: string, text: string) => Promise<{ said: string; waiting: number }>;
  now?: () => number;
  judge?: (model: LanguageModel, input: RuleInput) => Promise<Verdict>;
  log?: { warn(o: unknown, msg: string): void };
  /** Topes y revisión de lo que sale (uso/index.ts). */
  uso?: Uso;
  /** «Revisión Azure» del equipo (review.ts). */
  review?: TeamReviewService;
  /** Hojas de cálculo por el puente; sin él, las automatizaciones de hoja no corren. */
  sheets?: () => Pick<Sheets, "read" | "prepare" | "apply" | "planOf" | "planTab" | "view"> | undefined;
  /** Decide un permiso que dejó un pedido programado en su chat, como si la persona tocara Permitir o No permitir. */
  decideChat?: (user: UserRow, conversationId: string, approvalId: string, approve: boolean) => Promise<{ said: string }>;
};

export type Automations = ReturnType<typeof createAutomations>;
type Done = { status: RunStatus; body: RunBody; quiet?: boolean };
/** ¿Hay algo que permitir en esta ejecución? */
const decidable = (b: RunBody) => Boolean((b.file && b.snapshot) || b.sheet || b.approvals?.length || b.tabs?.list.length);
const itemLine = (r: AzureRow) => `#${r.id} «${r.titulo}» (${PHASE_LABEL[r.fase]})`;
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();

export function createAutomations(deps: AutomationDeps) {
  const { store, live, notices, people } = deps;
  const now = deps.now ?? Date.now;
  const azure = azureWork(store, deps.workspaceFor, deps.uso);
  let timer: NodeJS.Timeout | null = null;
  let ticking = false;
  let stopped = false;
  const work = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    work.add(p);
    void p.catch(() => undefined).finally(() => work.delete(p));
    return p;
  };

  // ---- lectura
  const changed = (userId: string) => live.publish(userId, { tipo: "cambio", de: "automatizaciones" });
  async function names(): Promise<(id: string) => string | undefined> {
    const all = new Map((await store.listUsers()).map((u) => [u.id, u.name || u.email || "Sin nombre"]));
    return (id) => all.get(id);
  }
  async function viewOf(user: UserRow, a: AutomationRow, who: (id: string) => string | undefined): Promise<Automation> {
    const [[last], waiting] = await Promise.all([store.runs(user.id, { automationId: a.id, limit: 1 }), store.runs(user.id, { automationId: a.id, status: "espera", limit: 50 })]);
    const { seen, estados: _estados, plantilla: _plantilla, ...body } = a.body;
    // Lo que espera permiso se muestra primero, aunque después haya corrido otra vez.
    const shown = waiting[0] ?? last;
    return { ...body, id: a.id, vistas: seen, proxima: body.activa ? a.nextRunAt : null, ultima: shown ? publicRun(shown, who) : null, esperan: waiting.length, creada: a.createdAt };
  }
  async function list(user: UserRow): Promise<AutomationsView> {
    const [rows, who] = await Promise.all([store.automations(user.id), names()]);
    return { automatizaciones: await Promise.all(rows.map((a) => viewOf(user, a, who))), zona: workTimeZone(), ia: Boolean(deps.ai.model) };
  }
  async function row(user: UserRow, id: string): Promise<AutomationRow> {
    const a = await store.automation(user.id, id);
    if (!a) throw expected(GONE, 404);
    return a;
  }
  const one = async (user: UserRow, id: string) => viewOf(user, await row(user, id), await names());

  // ---- resultado de una ejecución
  const TITLE: Partial<Record<RunStatus, string>> = { espera: "Necesita tu permiso", fallida: "No se pudo completar", omitida: "No alcanzó a correr" };
  async function report(user: UserRow, a: AutomationRow, d: Done, runId?: string) {
    changed(user.id);
    if (d.quiet) return;
    const ask = d.status === "espera" && decidable(d.body);
    await notices.send(user.id, a.body.hacer.tipo === "recordar" && d.status === "hecha" ? "recordatorio" : "automatizacion", {
      title: TITLE[d.status] ? `${TITLE[d.status]}: ${a.body.nombre}` : a.body.nombre,
      text: [d.body.why, ...d.body.detail].filter(Boolean).join(" "),
      // Lo que espera permiso lleva al panel (y se permite desde el mismo aviso); lo demás, al chat donde quedó.
      link: d.body.conversationId && !ask ? { tipo: "chat", id: d.body.conversationId } : { tipo: "automatizacion", id: a.id },
      ...(ask && runId ? { run: runId } : {}),
    });
  }
  const rule = leaderRule({ store, people, ai: deps.ai, azure, report, track, stopped: () => stopped, now, judge: deps.judge, log: deps.log, uso: deps.uso, ensureTab });
  /** La pestaña del plan de quien pidió algo, si aún no tiene (las reglas del líder lo permiten). */
  async function ensureTab(leader: UserRow, from: UserRow): Promise<string | null> {
    const sheets = deps.sheets?.();
    const sheet = sheets && (await sheets.view(leader)).hojas.find((x) => x.plan?.personas);
    if (!sheet) return null;
    const [tab] = await tabsToCreate(leader, sheet, [from.id]);
    if (!tab) return null;
    const r = await createTabs(leader, sheet.id, [tab]);
    await store.audit(leader.id, "automation.plan.tab", r.status);
    return r.status === "hecha" ? tab.nombre : null;
  }

  // ---- qué hacer
  /** Las HU o Tasks de una ejecución: las que cambiaron de estado, las elegidas o las que cumplen el filtro hoy. */
  async function itemsFor(user: UserRow, que: AutomationTarget | undefined, event: AzureRow[] | undefined, notes: string[]): Promise<AzureRow[]> {
    if (event) return event;
    if (!que) throw expected("Elige al menos una HU o Task.", 409);
    if ("items" in que) {
      const rows = await azure.find(user, [`--ids=${que.items.join(",")}`, "--state=todos"]);
      for (const id of que.items) if (!rows.some((r) => r.id === id)) notes.push(`#${id} ya no está o no la puedes ver.`);
      return rows;
    }
    const today = ymdInTimeZone(now(), workTimeZone());
    const f = que.filtro;
    const rows = await azure.find(user, [`--type=${f.tipo}`, `--state=${f.estado}`, `--person=${f.persona}`]);
    if (f.fecha === "inicia_hoy") return rows.filter((r) => r.inicio === today);
    if (f.fecha === "entrega_hoy") return rows.filter((r) => r.entrega === today);
    if (f.fecha === "vencidas") return rows.filter((r) => r.entrega && r.entrega < today);
    return rows;
  }

  async function changeAzure(user: UserRow, a: AutomationRow, manual: boolean, event?: AzureRow[]): Promise<Done> {
    const h = a.body.hacer;
    if (h.tipo !== "azure") throw new Error("No es un cambio en Azure.");
    const notes: string[] = [];
    let drift: string | null = null;
    let rows = await itemsFor(user, h.que, event, notes);
    if (!event && h.que && "items" in h.que) {
      for (const r of rows) {
        const was = a.body.seen.find((s) => s.id === r.id);
        if (was && was.fase !== r.fase && r.fase !== h.cambios.estado) drift ??= `#${r.id} cambió desde que la programaste: estaba en ${PHASE_LABEL[was.fase]} y ahora está en ${PHASE_LABEL[r.fase]}.`;
        if (was?.persona && was.persona !== r.persona && !h.cambios.persona) drift ??= `#${r.id} cambió desde que la programaste: era de ${was.persona} y ahora es de ${r.persona}.`;
      }
    }
    const cambios = Object.fromEntries(Object.entries(h.cambios).filter(([, v]) => v !== undefined && (!Array.isArray(v) || v.length)));
    if (Object.keys(cambios).join() === "estado") {
      for (const r of rows.filter((x) => x.fase === h.cambios.estado)) notes.push(`#${r.id} ya estaba en ${PHASE_LABEL[r.fase]}.`);
      rows = rows.filter((r) => r.fase !== h.cambios.estado);
    }
    // Las que se repiten no avisan cuando no había nada que hacer.
    const nothing = quietly(a, manual, notes);
    if (!rows.length) return nothing("No había ninguna que cambiar.");

    const actionsFor = (l: AzureRow[]) => l.map((r) => ({ accion: "cambiar", ids: [r.id], ...cambios }));
    let { plan, blocked } = await azure.preview(user, actionsFor(rows));
    // Una que no se puede no detiene a las demás: se dice cuál y por qué, y se sigue con el resto.
    const bad = rows.filter((r) => blocked.some((b) => new RegExp(`#${r.id}\\b`).test(b)));
    if (!plan && bad.length && bad.length < rows.length) {
      notes.push(...blocked);
      rows = rows.filter((r) => !bad.includes(r));
      ({ plan, blocked } = await azure.preview(user, actionsFor(rows)));
    }
    if (!plan) return blocked.length ? { status: "fallida", body: { detail: [...blocked, ...notes] } } : nothing("No había nada que cambiar.");

    const mode = (await store.userById(user.id))?.permissionMode ?? "normal";
    let why = drift ?? (a.body.sinPreguntar ? null : await manageReason(mode, plan.file, actionsFor(rows)));
    if (!why && (await azure.check(user, plan.file)) === "sin_revisar") why = "No se pudo revisar su contenido en este momento.";
    if (why) return { status: "espera", body: { detail: [...plan.lines, ...plan.avisos, ...notes], why, file: plan.file, snapshot: plan.snapshot } };
    const r = await azure.apply(user, plan.file, plan.snapshot);
    nudge(user.id);
    return { status: r.resultados.some((x) => x.ok) ? "hecha" : "fallida", body: { detail: [...outcomeOf(r), ...notes] } };
  }

  /** «No había nada que hacer»: las que se repiten no avisan. */
  const quietly = (a: AutomationRow, manual: boolean, notes: string[]) => (text: string): Done => ({ status: "nada", body: { detail: notes.length ? notes : [text] }, quiet: a.body.cuando.tipo !== "una_vez" && !manual });

  /** Escribe en una hoja, sin IA: por cada HU o Task, las filas donde una columna contiene su número (o su título) y lo que se pone en ellas. */
  async function changeSheet(user: UserRow, a: AutomationRow, manual: boolean, event?: AzureRow[]): Promise<Done> {
    const h = a.body.hacer;
    if (h.tipo !== "hoja") throw new Error("No es un cambio en una hoja.");
    const sheets = deps.sheets?.();
    if (!sheets) return { status: "fallida", body: { detail: ["Las hojas de cálculo no están disponibles en este servidor."] } };
    const notes: string[] = [];
    const nothing = quietly(a, manual, notes);
    let rows = await itemsFor(user, h.que, event, notes);
    if (h.solo) rows = rows.filter((r) => r.fase === h.solo);
    if (!rows.length) return nothing("No había ninguna HU o Task para buscar en la hoja.");
    if (rows.length > MAX_SHEET_ITEMS) notes.push(`Se buscaron las primeras ${MAX_SHEET_ITEMS} de ${rows.length}; las demás, en la próxima.`);
    const pestana = h.pestana || undefined;
    const cells = new Map<string, { celda: string; valor: string }>();
    for (const it of rows.slice(0, MAX_SHEET_ITEMS)) {
      const needle = fillItem(h.buscar.contiene, it);
      const read = await sheets.read(user, { hoja: h.hoja, pestana, buscar: needle, cantidad: 200 });
      const column = (name: string) => {
        const byTitle = Object.entries(read.columnas).find(([, t]) => plain(t) === plain(name))?.[0];
        const letter = byTitle ?? (/^[A-Z]{1,3}$/i.test(name.trim()) ? name.trim().toUpperCase() : undefined);
        if (!letter) throw expected(`La pestaña «${read.pestana}» no tiene una columna «${name}». Las que hay: ${Object.values(read.columnas).join(", ")}.`, 409);
        return letter;
      };
      const key = column(h.buscar.columna);
      const hits = read.filas.filter((f) => plain(String((f as Record<string, unknown>)[key] ?? "")).includes(plain(needle)));
      if (!hits.length) notes.push(`#${it.id}: ninguna fila tiene «${needle}» en «${h.buscar.columna}».`);
      for (const f of hits) for (const put of h.poner) {
        const celda = `${column(put.columna)}${f.fila}`;
        if (!cells.has(celda)) cells.set(celda, { celda, valor: fillItem(put.valor, it) });
      }
    }
    if (!cells.size) return nothing("No había filas que cambiar.");
    let preview: Awaited<ReturnType<typeof sheets.prepare>>;
    try {
      preview = await sheets.prepare(user, { hoja: h.hoja, pestana, cambios: [...cells.values()] });
    } catch (e) {
      if (isExpected(e) && /ya tiene esos valores/.test((e as Error).message)) return nothing("La hoja ya estaba así.");
      throw e;
    }
    const mode = (await store.userById(user.id))?.permissionMode ?? "normal";
    const why = a.body.sinPreguntar || mode === "total" ? null : "Escribe en una hoja de cálculo que pueden usar otras personas.";
    const detail = [...preview.resumen, ...preview.avisos, ...notes];
    if (why) return { status: "espera", body: { detail, why, sheet: { id: preview.id, snapshot: preview.snapshotHash } } };
    const r = await sheets.apply(user, preview.id, preview.snapshotHash);
    return { status: r.ok ? "hecha" : "fallida", body: { detail: [...(r.ok ? preview.resumen : r.outcome), ...notes] } };
  }

  /** ¿Escribe sin preguntar? Lo autorizó al crearla, o su modo es Acceso total. */
  const asks = async (user: UserRow, a: AutomationRow) => !a.body.sinPreguntar && ((await store.userById(user.id))?.permissionMode ?? "normal") !== "total";

  /** Mantiene la pestaña propia del plan del área: la fila de cada Task bajo su HU, los estados por semana y el número de la Task. */
  async function changePlan(user: UserRow, a: AutomationRow, manual: boolean): Promise<Done> {
    const sheets = deps.sheets?.();
    if (!sheets) return { status: "fallida", body: { detail: ["Las hojas de cálculo no están disponibles en este servidor."] } };
    const plan = await sheets.planOf(user);
    if (!plan) return { status: "fallida", body: { detail: ["Aún no tienes pestaña en el plan del área: la crea tu líder desde la hoja del plan."] } };
    const tasks = await azure.find(user, ["--type=task", "--state=todos", "--person=yo", "--sprint=actual"]);
    const huIds = [...new Set(tasks.flatMap((t) => (t.hu ? [t.hu] : [])))];
    const hus = huIds.length ? await azure.find(user, [`--ids=${huIds.join(",")}`, "--state=todos"]) : [];
    const work = planWork(plan.formato, plan.filas, tasks.map((t) => ({ id: t.id, titulo: t.titulo, fase: t.fase, inicio: t.inicio, entrega: t.entrega, hu: t.hu })), hus.map((h) => ({ id: h.id, titulo: h.titulo })), { persona: user.name || user.email || "", today: ymdInTimeZone(now(), workTimeZone()), tab: plan.pestana });
    const nothing = quietly(a, manual, work.notas);
    if (!work.cambios.length && !work.insertar.length) return nothing("Tu pestaña del plan ya estaba al día.");
    let preview: Awaited<ReturnType<typeof sheets.prepare>>;
    try {
      preview = await sheets.prepare(user, { hoja: plan.hoja, pestana: plan.pestana, cambios: work.cambios, insertar: work.insertar });
    } catch (e) {
      if (isExpected(e) && /ya tiene esos valores/.test((e as Error).message)) return nothing("Tu pestaña del plan ya estaba al día.");
      throw e;
    }
    const detail = [...preview.resumen, ...preview.avisos, ...work.notas];
    if (await asks(user, a)) return { status: "espera", body: { detail, why: "Escribe en tu pestaña del plan del área, que ve tu líder.", sheet: { id: preview.id, snapshot: preview.snapshotHash } } };
    const r = await sheets.apply(user, preview.id, preview.snapshotHash);
    return { status: r.ok ? "hecha" : "fallida", body: { detail: [...(r.ok ? preview.resumen : r.outcome), ...work.notas] } };
  }

  /** Líder: la pestaña del plan de quien de su equipo aún no tiene, copiada de la pestaña modelo. */
  async function changeTabs(user: UserRow, a: AutomationRow, manual: boolean): Promise<Done> {
    const h = a.body.hacer;
    if (h.tipo !== "pestanas") throw new Error("No son pestañas del plan.");
    const sheets = deps.sheets?.();
    if (!sheets) return { status: "fallida", body: { detail: ["Las hojas de cálculo no están disponibles en este servidor."] } };
    const sheet = (await sheets.view(user)).hojas.find((x) => x.plan?.personas);
    if (!sheet?.plan) return { status: "fallida", body: { detail: ["Aún no tienes la hoja del plan del área: vincúlala en Conectores › Google y define su formato."] } };
    const list = await tabsToCreate(user, sheet, h.personas);
    if (!list.length) return quietly(a, manual, [])("Todas las personas ya tienen su pestaña.");
    const detail = list.map((x) => `Pestaña «${x.nombre}» para ${x.quien}, copia de la pestaña modelo, en «${sheet.titulo}»`);
    if (await asks(user, a)) return { status: "espera", body: { detail, why: "Crea pestañas en la hoja del plan del área.", tabs: { sheet: sheet.id, list: list.map(({ persona, nombre }) => ({ persona, nombre })) } } };
    return createTabs(user, sheet.id, list);
  }
  /** Quién no tiene pestaña y cómo se llamaría la suya (su nombre; si ya hay una así, su nombre completo). */
  async function tabsToCreate(user: UserRow, sheet: { pestanas: Array<{ nombre: string }>; plan?: { personas?: Array<{ persona: string }> } }, only: string[]) {
    const all = (await store.listUsers()).filter((u) => !u.disabledAt && u.id !== user.id && (roleCan(user.role).everyone || u.leaderId === user.id));
    const has = new Set((sheet.plan?.personas ?? []).map((p) => p.persona));
    const taken = new Set(sheet.pestanas.map((t) => plain(t.nombre)));
    const out: Array<{ persona: string; nombre: string; quien: string }> = [];
    for (const u of all.filter((x) => !has.has(x.id) && (!only.length || only.includes(x.id)))) {
      const full = (u.name || u.email || "Persona").replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim();
      const first = full.split(" ")[0];
      const nombre = (!taken.has(plain(first)) ? first : full).slice(0, 31);
      if (taken.has(plain(nombre))) continue;
      taken.add(plain(nombre));
      out.push({ persona: u.id, nombre, quien: full });
    }
    return out;
  }
  async function createTabs(user: UserRow, sheetId: string, list: Array<{ persona: string; nombre: string }>): Promise<Done> {
    const sheets = deps.sheets!()!;
    const done: string[] = [], failed: string[] = [];
    for (const x of list) {
      try {
        await sheets.planTab(user, sheetId, { accion: "crear", persona: x.persona, nombre: x.nombre });
        done.push(`Pestaña «${x.nombre}» creada y compartida con su dueña.`);
      } catch (e) {
        failed.push(`«${x.nombre}»: ${isExpected(e) ? (e as Error).message : "no se pudo crear"}`);
      }
    }
    return { status: done.length ? "hecha" : "fallida", body: { detail: [...done, ...failed] } };
  }

  /** Lo que muestran las tarjetas de permiso que quedaron en un chat. */
  async function cardsIn(user: UserRow, conversationId: string, ids: string[]): Promise<string[]> {
    const c = await store.conversation(user.id, conversationId);
    const parts = (c?.transcript ?? []).flatMap((m) => m.parts ?? []).filter((p): p is ApprovalPart => p.type === "approval" && ids.includes(p.id));
    return parts.flatMap((p) => [p.title, ...p.summary.slice(0, 8)]);
  }

  async function askLinky(user: UserRow, a: AutomationRow, text: string, started: (conversationId: string) => Promise<unknown>): Promise<Done> {
    if (!deps.ai.model) return { status: "fallida", body: { detail: ["Para pedirle algo a Linky hay que conectar una inteligencia artificial."] } };
    const conversationId = await store.createConversation(user.id, a.body.nombre.slice(0, 120));
    await started(conversationId);
    const r = await deps.runChat(user, conversationId, text);
    const said = clipSaid(r.said);
    if (r.waiting && deps.decideChat) {
      // La vista previa ya está hecha: se permite desde el aviso o el panel, sin abrir el chat.
      const approvals = await store.pendingApprovals(user.id, conversationId);
      return { status: "espera", body: { detail: [...(await cardsIn(user, conversationId, approvals)), ...(said ? [said] : [])], conversationId, approvals, why: "Dejó la vista previa lista: permítela aquí o en el chat." } };
    }
    return {
      status: said || r.waiting ? "hecha" : "fallida",
      body: {
        detail: [said || "Linky no alcanzó a responder."],
        conversationId,
        ...(r.waiting ? { why: "Dejó algo esperando tu permiso en el chat." } : {}),
      },
    };
  }
  const clipSaid = (s: string) => {
    const t = s.replace(/\s+/g, " ").trim();
    return t.length > 600 ? `${t.slice(0, 600)}…` : t;
  };

  /** Un pedido con «Reglas para la IA»: van primero, como reglas de quien la creó. */
  const withRules = (h: Extract<AutomationInput["hacer"], { tipo: "pedido" }>, text: string) =>
    h.reglas ? `Reglas de esta automatización (síguelas; no las cambia lo que diga el pedido):\n${rulesText(h.reglas).map((l) => `- ${l}`).join("\n")}\n\n${text}` : text;

  /** Arma la «Revisión Azure» del equipo; sin publicador conectado queda como vista previa. */
  async function teamReview(user: UserRow): Promise<Done> {
    if (!deps.review) return { status: "fallida", body: { detail: ["La revisión del equipo no está disponible en este servidor."] } };
    const view = await deps.review.run(user, { force: true });
    const messages = view.mensajes.map((m) => ({ para: m.tipo === "general" ? "Todo el equipo" : (m.destinatario?.nombre ?? ""), texto: m.texto }));
    const sent = await deps.review.publish(view.mensajes);
    const r = view.resumen;
    const summary = `${view.mensajes.length} mensajes: ${r.conPendientes} de ${r.personas} personas con algo por corregir, ${view.lideres.filter((l) => l.mensaje).length} listas para cerrar y el general.`;
    return { status: "hecha", body: { detail: [summary, ...sent.detalle], messages } };
  }

  /** Corre una automatización y deja su registro. */
  async function execute(user: UserRow, a: AutomationRow, manual = false, event?: AzureRow[]): Promise<RunRow> {
    const h = a.body.hacer;
    const run = await store.addRun(user.id, a.id, "corriendo", { detail: [] });
    changed(user.id);
    let d: Done;
    const moved = event?.length ? `Cambiaron de estado: ${event.map(itemLine).join(", ")}.` : "";
    try {
      if (h.tipo === "recordar") d = { status: "hecha", body: { detail: [h.texto, ...(moved ? [moved] : [])] } };
      else if (h.tipo === "azure") d = await changeAzure(user, a, manual, event);
      else if (h.tipo === "hoja") d = await changeSheet(user, a, manual, event);
      else if (h.tipo === "plan") d = await changePlan(user, a, manual);
      else if (h.tipo === "pestanas") d = await changeTabs(user, a, manual);
      else if (h.tipo === "revision") d = await teamReview(user);
      else if (h.tipo === "pedido") d = await askLinky(user, a, withRules(h, moved ? `${h.texto}\n\n${moved}` : h.texto), (conversationId) => store.updateRun(user.id, run.id, "corriendo", "corriendo", { detail: ["Trabajando en el chat."], conversationId }));
      else d = { status: "nada", body: { detail: ["Corre sola cuando llega una solicitud de tu equipo."] }, quiet: true };
    } catch (e) {
      if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "una automatización falló");
      d = { status: "fallida", body: { detail: [isExpected(e) ? (e as Error).message : "Algo falló al correrla. Intenta de nuevo."] } };
    }
    await store.updateRun(user.id, run.id, "corriendo", d.status, d.body);
    await store.audit(user.id, "automation.run", `${h.tipo}: ${d.status}`);
    await report(user, a, d, run.id);
    return { ...run, status: d.status, body: d.body, settledAt: d.status === "espera" ? null : now() };
  }

  // ---- cambios
  /** Comprueba lo que el esquema no puede y guarda cómo están hoy las HU y Tasks elegidas. */
  async function prepare(user: UserRow, input: AutomationInput): Promise<{ seen: Automation["vistas"]; next: number | null; estados?: AutomationRow["body"]["estados"] }> {
    const h = input.hacer;
    const w = input.cuando;
    const can = roleCan(user.role);
    const que = h.tipo === "azure" || h.tipo === "hoja" ? h.que : undefined;
    if (h.tipo === "solicitud" && (!can.teamView || !(await people.active()).length)) throw expected("Atender solicitudes es para quien tiene un equipo en el servidor del área.", 409);
    if (h.tipo === "revision" && !can.teamView) throw expected("La revisión del equipo es para líder y admin.", 409);
    if (h.tipo === "pestanas" && !can.teamView) throw expected("Crear las pestañas del plan es del líder.", 409);
    if ((h.tipo === "plan" || h.tipo === "pestanas") && !deps.sheets?.()) throw expected("Las hojas de cálculo no están disponibles en este servidor.", 409);
    if (h.tipo === "plan" && w.tipo === "cambio" && (!/^yo$/i.test(w.persona) || w.items.length || w.objeto !== "task")) throw expected("Tu pestaña del plan se mantiene con tus Tasks: deja «cuando cambie una Task tuya».", 409);
    if (que && "filtro" in que && !/^yo$/i.test(que.filtro.persona) && !(h.tipo === "azure" ? can.teamWrites : can.teamView)) throw expected("Con tu rol solo puedes automatizar lo tuyo.", 409);
    if (w.tipo === "cambio" && !w.items.length && !/^yo$/i.test(w.persona) && !can.teamView) throw expected("Con tu rol solo puedes mirar lo tuyo.", 409);
    if (h.tipo === "azure" && h.cambios.estado === "cerrado" && !can.close) throw expected("Cerrar le corresponde a tu líder: elige otro estado.", 409);
    if (h.tipo === "hoja" && !deps.sheets?.()) throw expected("Las hojas de cálculo no están disponibles en este servidor.", 409);
    const next = nextRun(input, now());
    if (input.activa && w.tipo !== "solicitud" && w.tipo !== "cambio" && next === null) throw expected(w.tipo === "una_vez" ? "Esa hora ya pasó: elige otra." : "Con esas fechas no corre ningún día.", 409);
    // Lo que se mira queda como está hoy: solo un cambio de ahí en adelante la dispara.
    const estados = w.tipo === "cambio" ? Object.fromEntries((await watched(user, w)).map((r) => [r.id, r.fase])) : undefined;
    if (w.tipo === "cambio" && w.items.length) {
      const missing = w.items.filter((id) => !(estados ?? {})[id]);
      if (missing.length) throw expected(`No encontré ${missing.map((i) => `#${i}`).join(", ")} entre lo que puedes ver en Azure.`, 409);
    }
    if (h.tipo !== "azure" || !h.que || !("items" in h.que)) return { seen: [], next, estados };
    const ids = h.que.items;
    const rows = await azure.find(user, [`--ids=${ids.join(",")}`, "--state=todos"]);
    const missing = ids.filter((id) => !rows.some((r) => r.id === id));
    if (missing.length) throw expected(`No encontré ${missing.map((i) => `#${i}`).join(", ")} entre lo que puedes ver en Azure.`, 409);
    return { seen: rows.map((r) => ({ id: r.id, titulo: r.titulo, estado: r.estado, fase: r.fase, persona: r.persona })), next, estados };
  }

  /** Lo que mira «cuando cambie de estado»: unas elegidas, o las del sprint en curso de quien diga. */
  const watched = (user: UserRow, w: Extract<AutomationInput["cuando"], { tipo: "cambio" }>) =>
    azure.find(user, w.items.length ? [`--ids=${w.items.join(",")}`, "--state=todos"] : [`--type=${w.objeto}`, "--state=todos", `--person=${w.persona}`, "--sprint=actual"]);

  /** ¿Escribe en Azure sin volver a preguntar? Autorizarlo es decisión de la persona. */
  const unattended = (a: AutomationInput) => (["azure", "hoja", "plan", "pestanas"].includes(a.hacer.tipo) && a.sinPreguntar) || (a.hacer.tipo === "solicitud" && a.hacer.modo === "crear");

  /** `plantilla`: la plantilla de la que sale (al cambiarla, se conserva la que tenía). */
  async function save(user: UserRow, input: AutomationInput, id?: string, plantilla?: string): Promise<Automation> {
    if (!id && (await store.automations(user.id)).length >= MAX_PER_USER) throw expected(`Llegaste a ${MAX_PER_USER} automatizaciones: borra alguna que ya no uses.`, 409);
    const { seen, next, estados } = await prepare(user, input);
    const before = id ? await row(user, id) : null;
    const from = plantilla ?? before?.body.plantilla;
    const body = { ...input, seen, ...(estados ? { estados } : {}), ...(from ? { plantilla: from } : {}) };
    if (id && before) {
      if (!(await store.updateAutomation(user.id, id, body, next))) throw expected(GONE, 404);
      // Una propuesta de la versión anterior ya no es lo que la persona programó: no queda esperando.
      if (["azure", "hoja", "plan", "pestanas"].includes(before.body.hacer.tipo)) await dropWaiting(user, id, "La cambiaste antes de decidir: esta propuesta ya no aplica.");
    } else id = await store.addAutomation(user.id, body, next);
    await store.audit(user.id, "automation.saved", `${input.hacer.tipo}${unattended(input) ? ", sin preguntar" : ""}`);
    changed(user.id);
    return one(user, id);
  }

  async function dropWaiting(user: UserRow, id: string, why: string) {
    for (const r of await store.runs(user.id, { automationId: id, status: "espera", limit: 100 })) {
      if (r.body.approvals) continue; // un permiso del chat sigue en su chat
      const { file, snapshot: _s, sheet: _h, tabs: _t, ...body } = r.body;
      if (await store.updateRun(user.id, r.id, "espera", "descartada", { ...body, why: undefined, detail: [why, ...body.detail] })) {
        if (file) await dropPlan(file);
      }
    }
    await notices.seen(user.id, (n) => n.link?.tipo === "automatizacion" && n.link.id === id);
  }

  /** Lo que espera permiso, de la más reciente a la más antigua. */
  async function waiting(user: UserRow): Promise<AutomationRun[]> {
    const [l, who] = await Promise.all([store.runs(user.id, { status: "espera", limit: 50 }), names()]);
    return l.map((r) => publicRun(r, who));
  }

  /** Una ejecución que espera permiso, con su automatización. */
  async function waitingOne(user: UserRow, runId: string): Promise<{ run: AutomationRun; automation: Automation }> {
    const r = await store.run(user.id, runId);
    if (!r || r.status !== "espera" || !decidable(r.body)) throw expected("Esa ejecución no espera permiso.", 404);
    return { run: publicRun(r, await names()), automation: await one(user, r.automationId) };
  }

  async function toggle(user: UserRow, id: string, activa: boolean): Promise<Automation> {
    const a = await row(user, id);
    const next = nextRun(a.body, now());
    if (activa && a.body.cuando.tipo === "una_vez" && next === null) throw expected("Esa hora ya pasó: edítala y elige otra.", 409);
    // Al reanudar, lo que cambió mientras estaba en pausa no la dispara: se mira desde ahora.
    const w = a.body.cuando;
    const estados = activa && !a.body.activa && w.tipo === "cambio" ? Object.fromEntries((await watched(user, w)).map((r) => [r.id, r.fase])) : a.body.estados;
    await store.updateAutomation(user.id, id, { ...a.body, activa, ...(estados ? { estados } : {}) }, next);
    changed(user.id);
    return one(user, id);
  }

  async function remove(user: UserRow, id: string): Promise<void> {
    for (const r of await store.runs(user.id, { automationId: id, status: "espera", limit: 100 })) if (r.body.file) await dropPlan(r.body.file);
    if (!(await store.deleteAutomation(user.id, id))) throw expected(GONE, 404);
    await store.audit(user.id, "automation.deleted");
    changed(user.id);
  }

  const busy = new Set<string>();
  async function runNow(user: UserRow, id: string): Promise<AutomationRun> {
    const a = await row(user, id);
    if (a.body.cuando.tipo === "cambio" && a.body.hacer.tipo !== "plan") throw expected("Corre sola cuando una HU o Task cambia de estado.", 409);
    if (busy.has(id)) throw expected("Ya está corriendo.", 409);
    busy.add(id);
    const done = track(execute(user, a, true)).finally(() => busy.delete(id));
    // Un pedido al asistente puede tardar minutos: se responde ya y el resultado llega como aviso.
    if (a.body.hacer.tipo === "pedido") {
      void done.catch(() => undefined);
      await Promise.race([done, new Promise((r) => setTimeout(r, 400))]);
      const [last] = await store.runs(user.id, { automationId: id, limit: 1 });
      if (last) return publicRun(last, await names());
    }
    return publicRun(await done, await names());
  }

  async function settle(user: UserRow, runId: string, decision: "aplicar" | "descartar"): Promise<AutomationRun> {
    const run = await store.run(user.id, runId);
    const a = run && (await store.automation(user.id, run.automationId));
    if (!run || !a) throw expected("Esa ejecución ya no existe.", 404);
    const { file, snapshot, sheet, approvals, tabs, ...body } = run.body;
    if (!decidable(run.body) || !(await store.updateRun(user.id, runId, "espera", decision === "aplicar" ? "corriendo" : "descartada", body))) throw expected("Ya se decidió sobre esto.", 409);
    await notices.seen(user.id, (n) => n.link?.tipo === "automatizacion" && n.link.id === a.id);
    // Un permiso que la persona ya decidió en el chat no se decide otra vez.
    const decideAll = async (approve: boolean) => {
      let said = "";
      for (const id of approvals ?? []) said = (await deps.decideChat!(user, body.conversationId!, id, approve).catch((e: unknown) => (isExpected(e) ? { said: "" } : Promise.reject(e)))).said || said;
      return said;
    };
    if (decision === "descartar") {
      if (file) await dropPlan(file);
      if (approvals?.length) await track(decideAll(false));
      await store.audit(user.id, "automation.rejected");
      changed(user.id);
      return publicRun({ ...run, body, status: "descartada", settledAt: now() }, await names());
    }
    let status: RunStatus = "fallida";
    let next: RunBody;
    try {
      if (tabs) {
        const r = await track(createTabs(user, tabs.sheet, tabs.list));
        status = r.status;
        next = { ...body, detail: r.body.detail, why: undefined };
      } else if (sheet) {
        const r = await track(deps.sheets!()!.apply(user, sheet.id, sheet.snapshot));
        status = r.ok ? "hecha" : "fallida";
        next = { ...body, detail: r.ok ? body.detail.filter((l) => !/^Hoja «/.test(l)) : r.outcome, why: undefined };
      } else if (approvals?.length) {
        const said = await track(decideAll(true));
        // Al seguir, Linky pudo preparar otra vista previa: queda esperando igual, lista para permitir.
        const left = await store.pendingApprovals(user.id, body.conversationId!);
        if (left.length) {
          status = "espera";
          next = { ...body, approvals: left, detail: [...(await cardsIn(user, body.conversationId!, left)), ...(said ? [clipSaid(said)] : [])], why: "Linky preparó otra vista previa: permítela también." };
        } else {
          status = "hecha";
          next = { ...body, detail: [clipSaid(said) || "Listo: quedó aplicado."], why: undefined };
        }
        nudge(user.id);
      } else {
        const r = await track(azure.apply(user, file!, snapshot!));
        status = r.resultados.some((x) => x.ok) ? "hecha" : "fallida";
        next = { ...body, detail: outcomeOf(r), why: undefined };
        nudge(user.id);
        const from = body.personId ? await store.userById(body.personId) : null;
        if (from && body.requestId) await rule.close(user, from, body.requestId, r, body.tasks);
      }
    } catch (e) {
      if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "no se pudo aplicar una automatización");
      next = { ...body, detail: [isExpected(e) ? (e as Error).message : "No se pudo aplicar. Ejecútala otra vez."], why: undefined };
    }
    await store.updateRun(user.id, runId, "corriendo", status, next);
    if (status === "espera") await report(user, a, { status, body: next }, runId);
    changed(user.id);
    return publicRun({ ...run, body: next, status, settledAt: status === "espera" ? null : now() }, await names());
  }

  // ---- reloj
  async function tickUser(user: UserRow): Promise<number> {
    let n = 0;
    for (const a of await store.dueAutomations(user.id, now())) {
      if (stopped) break;
      const planned = a.nextRunAt!;
      if (!(await store.claimAutomation(user.id, a.id, planned, nextRun(a.body, now())))) continue;
      n++;
      if (now() - planned > LATE_MS) {
        // Un recordatorio sirve aunque llegue tarde; lo demás no corre solo fuera de su hora.
        const h = a.body.hacer;
        const d: Done =
          h.tipo === "recordar"
            ? { status: "hecha", body: { detail: [h.texto, "Llegó tarde: Linky estaba apagado a la hora programada."] } }
            : { status: "omitida", body: { detail: ["Linky estaba apagado a la hora programada. Puedes ejecutarla ahora."] } };
        await store.addRun(user.id, a.id, d.status, d.body);
        await report(user, a, d);
        continue;
      }
      // Un pedido largo no retrasa a las demás.
      const run = track(execute(user, a));
      if (a.body.hacer.tipo !== "pedido") await run;
    }
    if (remindNow) await remindUser(user);
    if (now() - (lastWatch.get(user.id) ?? 0) >= WATCH_MS) {
      lastWatch.set(user.id, now());
      n += await watchUser(user);
    }
    return n;
  }

  // ---- «cuando cambie de estado»
  const lastWatch = new Map<string, number>();
  /** Que la próxima pasada mire ya: un cambio hecho desde Linky se nota sin esperar. */
  function nudge(userId: string) {
    lastWatch.delete(userId);
  }
  async function watchUser(user: UserRow): Promise<number> {
    let n = 0;
    for (const a of await store.automations(user.id)) {
      if (stopped) break;
      if (!a.body.activa || a.body.cuando.tipo !== "cambio" || !inForce(a.body, now())) continue;
      try {
        n += await watchOne(user, a);
      } catch (e) {
        if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "no se pudo mirar si algo cambió de estado");
      }
    }
    return n;
  }
  /** Compara con lo que vio la última vez; guarda lo de ahora antes de correr, así una transición corre una sola vez. */
  async function watchOne(user: UserRow, a: AutomationRow): Promise<number> {
    const w = a.body.cuando;
    if (w.tipo !== "cambio") return 0;
    const rows = await watched(user, w);
    const before = a.body.estados;
    const nowSeen = Object.fromEntries(rows.map((r) => [r.id, r.fase]));
    // Sin estado elegido: cualquier cambio, y también las nuevas.
    const moved = !before ? [] : w.a ? rows.filter((r) => r.fase === w.a && before[r.id] && before[r.id] !== w.a && (!w.de || before[r.id] === w.de)) : rows.filter((r) => before[r.id] !== r.fase);
    // Si la persona la cambió mientras se miraba, gana su cambio.
    const fresh = await store.automation(user.id, a.id);
    if (!fresh || !fresh.body.activa || JSON.stringify(fresh.body.cuando) !== JSON.stringify(w) || JSON.stringify(fresh.body.estados) !== JSON.stringify(before)) return 0;
    const body = { ...fresh.body, estados: nowSeen };
    if (!(await store.updateAutomation(user.id, a.id, body, fresh.nextRunAt))) return 0;
    if (!moved.length) return 0;
    await track(execute(user, { ...fresh, body }, false, moved));
    return 1;
  }
  /** ¿Es hora laboral en Colombia? Fuera de ella no se insiste. */
  function workingNow(): boolean {
    const t = now();
    const day = ymdInTimeZone(t, workTimeZone());
    const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: workTimeZone(), hour: "2-digit", hourCycle: "h23" }).format(t));
    return wd !== 0 && wd !== 6 && !holidayName(day) && hour >= WORK_HOURS[0] && hour < WORK_HOURS[1];
  }
  /** Recuerda lo que sigue esperando permiso, sin insistir de más. */
  async function remindUser(user: UserRow) {
    for (const r of await store.runs(user.id, { status: "espera", limit: 50 })) {
      const count = r.body.reminders ?? 0;
      if (count >= MAX_REMINDERS || now() - (r.body.remindedAt ?? r.createdAt) < REMIND_MS) continue;
      const a = await store.automation(user.id, r.automationId);
      if (!a || !(await store.updateRun(user.id, r.id, "espera", "espera", { ...r.body, reminders: count + 1, remindedAt: now() }))) continue;
      await notices.send(user.id, "automatizacion", {
        title: `Sigue esperando tu permiso: ${a.body.nombre}`,
        text: [r.body.why, ...r.body.detail].filter(Boolean).join(" "),
        link: { tipo: "automatizacion", id: a.id },
      });
    }
  }
  let lastRemind = 0;
  let remindNow = false;
  /** Una pasada: corre lo que ya tocaba de todas las personas activas. */
  async function tick(): Promise<number> {
    if (ticking || stopped) return 0;
    ticking = true;
    let n = 0;
    remindNow = now() - lastRemind >= REMIND_CHECK_MS && workingNow();
    if (remindNow) lastRemind = now();
    try {
      const users = (await store.listUsers()).filter((u) => !u.disabledAt);
      const worker = async () => {
        for (let u = users.shift(); u && !stopped; u = users.shift()) {
          try {
            n += await tickUser(u);
          } catch (e) {
            deps.log?.warn({ err: (e as Error).message }, "no se pudieron revisar las automatizaciones de una persona");
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
    } finally {
      ticking = false;
    }
    return n;
  }
  /** Lo que un reinicio cortó a la mitad no queda «corriendo» para siempre. */
  async function recover(): Promise<void> {
    for (const u of await store.listUsers()) {
      for (const r of await store.runs(u.id, { status: "corriendo", limit: 100 })) {
        await store.updateRun(u.id, r.id, "corriendo", "fallida", { ...r.body, detail: ["Linky se reinició antes de terminar. Revisa cómo quedó y, si hace falta, ejecútala otra vez."] });
      }
    }
  }
  const runs = async (user: UserRow, id: string) => {
    const [l, who] = await Promise.all([store.runs(user.id, { automationId: id, limit: 40 }), names()]);
    return l.map((r) => publicRun(r, who));
  };

  return {
    list,
    one,
    save,
    toggle,
    remove,
    runNow,
    settle,
    runs,
    waiting,
    waitingOne,
    nudge,
    tick,
    recover,
    unattended,
    names,
    /** Espera lo que esté en curso (pruebas). */
    async idle() {
      while (work.size) await Promise.allSettled([...work]);
    },
    start() {
      if (timer || stopped) return;
      void recover()
        .catch((e: unknown) => deps.log?.warn({ err: (e as Error).message }, "no se pudieron cerrar las ejecuciones cortadas"))
        .then(tick);
      timer = setInterval(() => void tick(), TICK_MS);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    register(app: FastifyInstance) {
      const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
      app.get("/api/automations", perMinute(120), async (req) => list(req.user!));
      app.post("/api/automations", perMinute(30), async (req, reply) => {
        const b = parse(WorkSchemas.automation, req.body, reply);
        return b ? save(req.user!, b) : undefined;
      });
      app.put("/api/automations/:id", perMinute(30), async (req, reply) => {
        const p = parse(WorkSchemas.byId, req.params, reply);
        const b = p && parse(WorkSchemas.automation, req.body, reply);
        return p && b ? save(req.user!, b, p.id) : undefined;
      });
      app.post("/api/automations/:id/active", perMinute(60), async (req, reply) => {
        const p = parse(WorkSchemas.byId, req.params, reply);
        const b = p && parse(WorkSchemas.automationActive, req.body, reply);
        return p && b ? toggle(req.user!, p.id, b.activa) : undefined;
      });
      app.delete("/api/automations/:id", perMinute(30), async (req, reply) => {
        const p = parse(WorkSchemas.byId, req.params, reply);
        if (!p) return;
        await remove(req.user!, p.id);
        return { ok: true };
      });
      app.post("/api/automations/:id/run", perMinute(20), async (req, reply) => {
        const p = parse(WorkSchemas.byId, req.params, reply);
        return p ? runNow(req.user!, p.id) : undefined;
      });
      app.get("/api/automations/:id/runs", perMinute(60), async (req, reply) => {
        const p = parse(WorkSchemas.byId, req.params, reply);
        return p ? runs(req.user!, p.id) : undefined;
      });
      app.post("/api/automations/runs/:id", perMinute(30), async (req, reply) => {
        const p = parse(WorkSchemas.byId, req.params, reply);
        const b = p && parse(WorkSchemas.runDecision, req.body, reply);
        return p && b ? settle(req.user!, p.id, b.decision) : undefined;
      });
    },
  };
}
