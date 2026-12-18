/**
 * Automatizaciones: corren en el servidor a su hora (o al llegar una solicitud) con la credencial y el alcance de su
 * dueña. Ninguna escribe algo distinto de lo que muestra su propuesta:
 * - Un cambio en Azure pasa por la misma vista previa del panel. Se aplica solo si es de rutina para el modo de permiso de
 *   la persona o si ella lo autorizó al crearla (`sinPreguntar`); si no, queda esperando su permiso.
 * - Si una HU o Task elegida ya no está como cuando se programó, siempre se pregunta.
 * - Un pedido al asistente corre como un chat más, con sus mismos permisos.
 * Cada ejecución se toma una sola vez en la base: reiniciar el servidor no la repite.
 */
import type { FastifyInstance } from "fastify";
import type { LanguageModel } from "ai";
import { ymdInTimeZone } from "../../../agent/lib/planning/dates.js";
import { holidayName } from "../../../agent/lib/ripor/holidays.js";
import { workTimeZone } from "../../../agent/lib/planning/schedule.js";
import type { AzureRow } from "../../shared/protocol.js";
import { roleCan } from "../../shared/roles.js";
import { WorkSchemas, type Automation, type AutomationInput, type AutomationRun, type AutomationsView, type RunStatus } from "../../shared/work.js";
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
import { PHASE_LABEL, nextRun } from "./when.js";

/** Con más retraso que esto (Linky estuvo apagado) ya no corre sola: se avisa y la persona decide. Un recordatorio llega igual. */
const LATE_MS = 60 * 60_000;
/** Lo que espera permiso se recuerda cada tanto, en horario laboral, unas pocas veces. */
const REMIND_MS = 4 * 60 * 60_000;
const MAX_REMINDERS = 3;
const WORK_HOURS = [7, 18] as const;
const REMIND_CHECK_MS = 5 * 60_000;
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
};

export type Automations = ReturnType<typeof createAutomations>;
type Done = { status: RunStatus; body: RunBody; quiet?: boolean };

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
    const { seen, ...body } = a.body;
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
  async function report(user: UserRow, a: AutomationRow, d: Done) {
    changed(user.id);
    if (d.quiet) return;
    await notices.send(user.id, a.body.hacer.tipo === "recordar" && d.status === "hecha" ? "recordatorio" : "automatizacion", {
      title: TITLE[d.status] ? `${TITLE[d.status]}: ${a.body.nombre}` : a.body.nombre,
      text: [d.body.why, ...d.body.detail].filter(Boolean).join(" "),
      link: d.body.conversationId ? { tipo: "chat", id: d.body.conversationId } : { tipo: "automatizacion", id: a.id },
    });
  }
  const rule = leaderRule({ store, people, ai: deps.ai, azure, report, track, stopped: () => stopped, now, judge: deps.judge, log: deps.log, uso: deps.uso });

  // ---- qué hacer
  async function changeAzure(user: UserRow, a: AutomationRow, manual: boolean): Promise<Done> {
    const h = a.body.hacer;
    if (h.tipo !== "azure") throw new Error("No es un cambio en Azure.");
    const today = ymdInTimeZone(now(), workTimeZone());
    const notes: string[] = [];
    let drift: string | null = null;
    let rows: AzureRow[];
    if ("items" in h.que) {
      rows = await azure.find(user, [`--ids=${h.que.items.join(",")}`, "--state=todos"]);
      for (const id of h.que.items) if (!rows.some((r) => r.id === id)) notes.push(`#${id} ya no está o no la puedes ver.`);
      for (const r of rows) {
        const was = a.body.seen.find((s) => s.id === r.id);
        if (was && was.fase !== r.fase && r.fase !== h.cambios.estado) drift ??= `#${r.id} cambió desde que la programaste: estaba en ${PHASE_LABEL[was.fase]} y ahora está en ${PHASE_LABEL[r.fase]}.`;
        if (was?.persona && was.persona !== r.persona && !h.cambios.persona) drift ??= `#${r.id} cambió desde que la programaste: era de ${was.persona} y ahora es de ${r.persona}.`;
      }
    } else {
      const f = h.que.filtro;
      rows = await azure.find(user, [`--type=${f.tipo}`, `--state=${f.estado}`, `--person=${f.persona}`]);
      if (f.fecha === "inicia_hoy") rows = rows.filter((r) => r.inicio === today);
      if (f.fecha === "entrega_hoy") rows = rows.filter((r) => r.entrega === today);
      if (f.fecha === "vencidas") rows = rows.filter((r) => r.entrega && r.entrega < today);
    }
    const cambios = Object.fromEntries(Object.entries(h.cambios).filter(([, v]) => v !== undefined && (!Array.isArray(v) || v.length)));
    if (Object.keys(cambios).join() === "estado") {
      for (const r of rows.filter((x) => x.fase === h.cambios.estado)) notes.push(`#${r.id} ya estaba en ${PHASE_LABEL[r.fase]}.`);
      rows = rows.filter((r) => r.fase !== h.cambios.estado);
    }
    // Las que se repiten no avisan cuando no había nada que hacer.
    const nothing = (text: string): Done => ({ status: "nada", body: { detail: notes.length ? notes : [text] }, quiet: a.body.cuando.tipo !== "una_vez" && !manual });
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
    return { status: r.resultados.some((x) => x.ok) ? "hecha" : "fallida", body: { detail: [...outcomeOf(r), ...notes] } };
  }

  async function askLinky(user: UserRow, a: AutomationRow, text: string, started: (conversationId: string) => Promise<unknown>): Promise<Done> {
    if (!deps.ai.model) return { status: "fallida", body: { detail: ["Para pedirle algo a Linky hay que conectar una inteligencia artificial."] } };
    const conversationId = await store.createConversation(user.id, a.body.nombre.slice(0, 120));
    await started(conversationId);
    const r = await deps.runChat(user, conversationId, text);
    const said = r.said.replace(/\s+/g, " ").trim();
    return {
      status: said || r.waiting ? "hecha" : "fallida",
      body: {
        detail: [said ? (said.length > 600 ? `${said.slice(0, 600)}…` : said) : "Linky no alcanzó a responder."],
        conversationId,
        ...(r.waiting ? { why: "Dejó algo esperando tu permiso en el chat." } : {}),
      },
    };
  }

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
  async function execute(user: UserRow, a: AutomationRow, manual = false): Promise<RunRow> {
    const h = a.body.hacer;
    const run = await store.addRun(user.id, a.id, "corriendo", { detail: [] });
    changed(user.id);
    let d: Done;
    try {
      if (h.tipo === "recordar") d = { status: "hecha", body: { detail: [h.texto] } };
      else if (h.tipo === "azure") d = await changeAzure(user, a, manual);
      else if (h.tipo === "revision") d = await teamReview(user);
      else if (h.tipo === "pedido") d = await askLinky(user, a, h.texto, (conversationId) => store.updateRun(user.id, run.id, "corriendo", "corriendo", { detail: ["Trabajando en el chat."], conversationId }));
      else d = { status: "nada", body: { detail: ["Corre sola cuando llega una solicitud de tu equipo."] }, quiet: true };
    } catch (e) {
      if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "una automatización falló");
      d = { status: "fallida", body: { detail: [isExpected(e) ? (e as Error).message : "Algo falló al correrla. Intenta de nuevo."] } };
    }
    await store.updateRun(user.id, run.id, "corriendo", d.status, d.body);
    await store.audit(user.id, "automation.run", `${h.tipo}: ${d.status}`);
    await report(user, a, d);
    return { ...run, status: d.status, body: d.body, settledAt: d.status === "espera" ? null : now() };
  }

  // ---- cambios
  /** Comprueba lo que el esquema no puede y guarda cómo están hoy las HU y Tasks elegidas. */
  async function prepare(user: UserRow, input: AutomationInput): Promise<{ seen: Automation["vistas"]; next: number | null }> {
    const h = input.hacer;
    const can = roleCan(user.role);
    if (h.tipo === "solicitud" && (!can.teamView || !(await people.active()).length)) throw expected("Atender solicitudes es para quien tiene un equipo en el servidor del área.", 409);
    if (h.tipo === "revision" && !can.teamView) throw expected("La revisión del equipo es para líder y admin.", 409);
    if (h.tipo === "azure" && "filtro" in h.que && !/^yo$/i.test(h.que.filtro.persona) && !can.teamWrites) throw expected("Con tu rol solo puedes automatizar lo tuyo.", 409);
    if (h.tipo === "azure" && h.cambios.estado === "cerrado" && !can.close) throw expected("Cerrar le corresponde a tu líder: elige otro estado.", 409);
    const next = nextRun(input, now());
    if (input.activa && input.cuando.tipo !== "solicitud" && next === null) throw expected(input.cuando.tipo === "una_vez" ? "Esa hora ya pasó: elige otra." : "Con esas fechas no corre ningún día.", 409);
    if (h.tipo !== "azure" || !("items" in h.que)) return { seen: [], next };
    const ids = h.que.items;
    const rows = await azure.find(user, [`--ids=${ids.join(",")}`, "--state=todos"]);
    const missing = ids.filter((id) => !rows.some((r) => r.id === id));
    if (missing.length) throw expected(`No encontré ${missing.map((i) => `#${i}`).join(", ")} entre lo que puedes ver en Azure.`, 409);
    return { seen: rows.map((r) => ({ id: r.id, titulo: r.titulo, estado: r.estado, fase: r.fase, persona: r.persona })), next };
  }

  /** ¿Escribe en Azure sin volver a preguntar? Autorizarlo es decisión de la persona. */
  const unattended = (a: AutomationInput) => (a.hacer.tipo === "azure" && a.sinPreguntar) || (a.hacer.tipo === "solicitud" && a.hacer.modo === "crear");

  async function save(user: UserRow, input: AutomationInput, id?: string): Promise<Automation> {
    if (!id && (await store.automations(user.id)).length >= MAX_PER_USER) throw expected(`Llegaste a ${MAX_PER_USER} automatizaciones: borra alguna que ya no uses.`, 409);
    const { seen, next } = await prepare(user, input);
    if (id) {
      const before = await row(user, id);
      if (!(await store.updateAutomation(user.id, id, { ...input, seen }, next))) throw expected(GONE, 404);
      // Una propuesta de la versión anterior ya no es lo que la persona programó: no queda esperando.
      if (before.body.hacer.tipo === "azure") await dropWaiting(user, id, "La cambiaste antes de decidir: esta propuesta ya no aplica.");
    } else id = await store.addAutomation(user.id, { ...input, seen }, next);
    await store.audit(user.id, "automation.saved", `${input.hacer.tipo}${unattended(input) ? ", sin preguntar" : ""}`);
    changed(user.id);
    return one(user, id);
  }

  async function dropWaiting(user: UserRow, id: string, why: string) {
    for (const r of await store.runs(user.id, { automationId: id, status: "espera", limit: 100 })) {
      const { file, snapshot: _s, ...body } = r.body;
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
    if (!r || r.status !== "espera" || !r.body.file) throw expected("Esa ejecución no espera permiso.", 404);
    return { run: publicRun(r, await names()), automation: await one(user, r.automationId) };
  }

  async function toggle(user: UserRow, id: string, activa: boolean): Promise<Automation> {
    const a = await row(user, id);
    const next = nextRun(a.body, now());
    if (activa && a.body.cuando.tipo === "una_vez" && next === null) throw expected("Esa hora ya pasó: edítala y elige otra.", 409);
    await store.updateAutomation(user.id, id, { ...a.body, activa }, next);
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
    const { file, snapshot, ...body } = run.body;
    if (!file || !snapshot || !(await store.updateRun(user.id, runId, "espera", decision === "aplicar" ? "corriendo" : "descartada", body))) throw expected("Ya se decidió sobre esto.", 409);
    await notices.seen(user.id, (n) => n.link?.tipo === "automatizacion" && n.link.id === a.id);
    if (decision === "descartar") {
      await dropPlan(file);
      await store.audit(user.id, "automation.rejected");
      changed(user.id);
      return publicRun({ ...run, body, status: "descartada", settledAt: now() }, await names());
    }
    let status: RunStatus = "fallida";
    let next: RunBody;
    try {
      const r = await track(azure.apply(user, file, snapshot));
      status = r.resultados.some((x) => x.ok) ? "hecha" : "fallida";
      next = { ...body, detail: outcomeOf(r), why: undefined };
      const from = body.personId ? await store.userById(body.personId) : null;
      if (from && body.requestId) await rule.close(user, from, body.requestId, r, body.tasks);
    } catch (e) {
      if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "no se pudo aplicar una automatización");
      next = { ...body, detail: [isExpected(e) ? (e as Error).message : "No se pudo aplicar. Ejecútala otra vez."], why: undefined };
    }
    await store.updateRun(user.id, runId, "corriendo", status, next);
    changed(user.id);
    return publicRun({ ...run, body: next, status, settledAt: now() }, await names());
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
    return n;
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
