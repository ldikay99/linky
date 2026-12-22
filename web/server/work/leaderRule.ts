/**
 * Atiende lo que le escriben a un líder con una automatización «cuando llegue una solicitud»: su asistente (requestAgent.ts)
 * entiende qué pide la persona, busca en Azure con la credencial del líder y deja la propuesta lista. Aquí se decide lo que el
 * modelo no decide: a nombre de quién va, qué ponen siempre las reglas del líder (sprint, etiquetas, CECO, Feature), qué
 * espera su permiso y qué se le dice a cada quien.
 *
 * Todo lo que se escribe en Azure espera el permiso del líder; en modo «crear», una Task nueva queda sin esperar. Un mensaje
 * suelto que pide algo se vuelve una solicitud con su estado; uno que no pide nada queda como mensaje. Si la persona agrega
 * algo mientras la propuesta espera, la nueva reemplaza a la anterior. Lo que no se pudo preparar le queda al líder en
 * Mensajes y la persona lo sabe. Si la solicitud llegó por Google Chat, lo que se le responde le llega también en su hilo (`echo`).
 */
import { stripDates } from "../../../agent/lib/planning/noDates.js";
import type { AzureApplied } from "../../shared/protocol.js";
import { ownCriteria } from "../../shared/criteria.js";
import { roleCan } from "../../shared/roles.js";
import type { AiRules, AutomationStep, RunStatus } from "../../shared/work.js";
import { parseHuTitle } from "../../../agent/lib/azure/ceco.js";
import { todayYmd } from "../../../agent/lib/planning/dates.js";
import type { Ai } from "../ai/providers.js";
import { isExpected } from "../errors.js";
import type { RequestRow, Store, UserRow } from "../store/db.js";
import type { AutomationRow, RunBody, RunRow } from "../store/work.js";
import type { Uso } from "../uso/index.js";
import { dropPlan, outcomeOf, type Plan, type WorkAction, type azureWork } from "./azureWork.js";
import type { People } from "./people.js";
import { readableBy } from "./readable.js";
import { requestAgent, type Agent, type AgentInput, type Kit, type Said } from "./requestAgent.js";
import { inForce } from "./when.js";

/**
 * El CECO y el servicio de una HU pedida: los de las reglas del líder mandan; si no los fijan, los que dijo la persona. Con CECO,
 * el título lo arma manage.ts con el formato del área: si el modelo ya lo escribió con ese formato, se toma solo su tema (su
 * consecutivo no se inventa). Un título ya armado sin servicio ni Feature conocidos se deja como está: no hay de dónde sacar
 * el código de servicio.
 */
export function huArea(formato: AiRules["formato"], v: { titulo: string; ceco?: string | null; servicio?: string | null }): { ceco?: string; servicio?: string; titulo?: string } {
  // «N/A», «ninguno», «-»…: no es un dato, no arma título.
  const real = (x?: string | null) => (x?.trim() && !/^(n\/?a|na|no aplica|ningun[oa]?|sin|none|-+|\?+)$/i.test(x.trim()) ? x.trim() : undefined);
  const ceco = formato.ceco.trim() || real(v.ceco);
  const servicio = formato.feature ? undefined : real(v.servicio);
  const parsed = ceco ? parseHuTitle(v.titulo.trim()) : null;
  // Ya armado (también con un código que no es de dos letras) y sin de dónde sacar el servicio: como lo escribió.
  if (ceco && /^HU[_-][\d.]+_[A-Z]{2,5}_\d{3}_/i.test(v.titulo.trim()) && (!parsed || (!servicio && !formato.feature))) return {};
  return { ...(ceco ? { ceco: ceco.slice(0, 120) } : {}), ...(servicio ? { servicio: servicio.slice(0, 300) } : {}), ...(parsed?.resto.trim() ? { titulo: parsed.resto.trim().slice(0, 250) } : {}) };
}

/** A nombre de quien pide: lo escribió así el modelo, o no dijo a quién. */
const SELF = /^(el |la )?(solicitante|persona)$/i;
const personOf = (a: WorkAction) => (typeof a.persona === "string" ? a.persona.trim() : "");

/** Cuántas veces se le pregunta a una persona por la misma solicitud antes de dejársela al líder. */
const MAX_ASKS = 3;
/** Cuánto de la conversación lee el asistente. */
const TALK = 40;
const nameOf = (u: UserRow) => u.name || u.email || "la persona";
/** El paso «atender la solicitud» de una automatización (va solo, con «cuando llegue una solicitud»). */
export const requestStep = (a: AutomationRow): Extract<AutomationStep, { tipo: "solicitud" }> | null => {
  const p = a.body.pasos.find((x) => x.tipo === "solicitud");
  return p?.tipo === "solicitud" ? p : null;
};

export type RuleDeps = {
  store: Store;
  people: People;
  ai: Ai;
  azure: ReturnType<typeof azureWork>;
  report: (leader: UserRow, a: AutomationRow, d: { status: RunStatus; body: RunBody; quiet?: boolean }, runId?: string) => Promise<void>;
  track: <T>(p: Promise<T>) => Promise<T>;
  stopped: () => boolean;
  now: () => number;
  /** El asistente simulado (pruebas). */
  agente?: Agent;
  log?: { warn(o: unknown, msg: string): void };
  uso?: Uso;
  /** Crea la pestaña del plan de la persona si aún no tiene. El nombre de la pestaña, o null si ya tenía o no se pudo. */
  ensureTab?: (leader: UserRow, from: UserRow) => Promise<string | null>;
  /** Lo que se le dice a quien pidió algo, también donde lo pidió (p. ej. su hilo de Google Chat). */
  echo?: (leader: UserRow, requestId: string, text: string) => Promise<void>;
};

export function leaderRule(deps: RuleDeps) {
  const { store, people, azure, report } = deps;
  const think = deps.agente ?? requestAgent;
  /** Le escribe a quien pidió algo en Mensajes y, si lo pidió por otro lado, también allá. */
  const tell = async (leader: UserRow, from: UserRow, requestId: string, text: string, items?: number[]) => {
    await people.sendAuto(leader, from, text, items);
    await deps.echo?.(leader, requestId, text).catch(() => undefined);
  };

  /** La regla activa y vigente para esta persona: primero la que la nombra, luego la que atiende a cualquiera. */
  async function ruleFor(leader: UserRow, from: UserRow): Promise<AutomationRow | null> {
    if (!roleCan(leader.role).teamView) return null;
    const rules = (await store.automations(leader.id)).flatMap((a) => {
      const step = requestStep(a);
      return a.body.activa && step && inForce(a.body, deps.now()) ? [{ a, personas: step.personas }] : [];
    });
    return (rules.find((r) => r.personas.includes(from.id)) ?? rules.find((r) => !r.personas.length))?.a ?? null;
  }

  /** Las formas de encontrar a la persona en Azure, de la más segura a la menos: la que vinculó el admin, la suya, su correo, su nombre. */
  async function accountsOf(from: UserRow): Promise<string[]> {
    const own = await azure.ownAccount(from).catch(() => [] as string[]);
    return [...new Set([from.azureAccount, ...own, from.email, from.name].map((x) => x?.trim() ?? "").filter(Boolean))];
  }

  type Message = { id: string; text: string; items: number[] };
  type Proposal = { plan: Plan | null; borrar: Array<{ id: number; snapshot: string }>; lines: string[]; resumen: string; tasks: boolean; cambio: boolean; solo: boolean };

  /** Lo que el modelo propone, con lo que pone el servidor: a nombre de quién y los valores de las reglas del líder. */
  function prepare(a: WorkAction, rule: NonNullable<ReturnType<typeof requestStep>>, leader: UserRow, accounts: string[]): WorkAction {
    const { formato } = rule.reglas;
    const fresh = a.accion === "crear_hu" || a.accion === "crear_task" || a.accion === "clonar";
    const out: WorkAction = { ...a };
    const said = personOf(a);
    if (SELF.test(said) || (fresh && !said)) {
      const [first, ...rest] = accounts;
      delete out.persona;
      if (first) Object.assign(out, { persona: first }, fresh ? { ...(rest.length ? { persona_alternativas: rest } : {}), si_no_esta: rule.sinCuenta === "lider" ? "yo" : "nadie" } : {});
    } else if (/^(el |la )?l[ií]der$/i.test(said) || said === leader.name) out.persona = "yo";
    for (const k of ["titulo", "descripcion", "comentario"] as const) if (typeof out[k] === "string") out[k] = stripDates(out[k] as string);
    if (typeof out.titulo === "string") out.titulo = out.titulo.slice(0, 250);
    if (Array.isArray(a.tasks)) out.tasks = (a.tasks as Array<{ titulo: string; descripcion?: string }>).map((t) => ({ ...t, titulo: stripDates(t.titulo).slice(0, 250), ...(t.descripcion ? { descripcion: stripDates(t.descripcion) } : {}) }));
    if (fresh && rule.etiquetas.length) out.etiquetas = [...new Set([...((a.etiquetas as string[] | undefined) ?? []), ...rule.etiquetas])];
    if ((a.accion === "crear_hu" || a.accion === "clonar") && !a.sprint) out.sprint = rule.sprint;
    if (a.accion === "crear_hu") {
      const area = huArea(formato, { titulo: String(out.titulo ?? ""), ceco: a.ceco as string | undefined, servicio: a.servicio as string | undefined });
      delete out.ceco;
      delete out.servicio;
      Object.assign(out, area, formato.feature ? { feature: formato.feature } : {});
    }
    return out;
  }

  /** `message`: el mensaje suelto que escribió; si resulta ser un pedido, se vuelve una solicitud. */
  async function attend(leader: UserRow, from: UserRow, asked: RequestRow | null, message?: Message): Promise<void> {
    const a = await ruleFor(leader, from);
    const rule = a && requestStep(a);
    if (!a || !rule) return;
    let request = asked;
    const boss = nameOf(leader);
    const who = nameOf(from);
    const open = async () => (request ??= await people.requests.open(from, leader, message!));
    const finish = async (status: RunStatus, body: RunBody, quiet = false) => {
      const run = await store.addRun(leader.id, a.id, status, { personId: from.id, requestId: (await open()).id, ...body });
      await store.audit(leader.id, "automation.request", status);
      await report(leader, a, { status, body, quiet }, run.id);
    };
    const say = async (text: string, items?: number[]) => tell(leader, from, (await open()).id, text, items);
    const before: RunRow[] = request ? (await store.runs(leader.id, { automationId: a.id, limit: 60 })).filter((r) => r.body.requestId === request!.id) : [];
    const waiting = before.find((r) => r.status === "espera");
    /** No se atendió: la persona lo sabe, sin detalles de la cuenta del líder, y él ve por qué. */
    const notNow = async (why: string) => {
      await say(`No pude dejar esto listo ahora. Le quedó a ${boss} en sus mensajes para resolverlo.`);
      return finish("fallida", { detail: [why] });
    };
    // Lo que no depende del modelo va primero: sin Azure listo no se gasta.
    const missing = await azure.missing(leader);
    if (missing) return notNow(`Lo que pide ${who} te espera en Mensajes. ${missing}`);
    const model = deps.ai.modelFor?.(leader.id, "chat") ?? deps.ai.model;
    if (!model) return notNow(`No hay una inteligencia artificial conectada: lo que pide ${who} te espera en Mensajes.`);
    if (deps.uso && !(await deps.uso.empezar(leader.id))) return notNow(`Llegaste a tu tope de uso del asistente por hoy: lo que pide ${who} te espera en Mensajes.`);

    let proposal: Proposal | null = null;
    try {
      const talk = (await store.messages(leader.id, from.id, { limit: TALK })).reverse();
      const mensajes: Said[] = talk.map((m) => ({ de: m.auto ? "linky" : m.fromUser === from.id ? "persona" : "lider", texto: `${m.text}${m.items.length ? ` (${m.items.map((i) => `#${i}`).join(", ")})` : ""}` }));
      const byIds = (u: UserRow) => (ids: number[]) => azure.find(u, [`--ids=${ids.join(",")}`, "--state=todos"]);
      const [accounts, recent, reads] = await Promise.all([accountsOf(from), azure.find(leader, ["--type=hu", "--state=todos", "--days=60"]).then((r) => r.slice(0, 8), () => []), azure.reads(from)]);
      const readable = readableBy({ accounts: [from.azureAccount, from.email].filter((x): x is string => Boolean(x)), asReader: reads ? byIds(from) : null, asLeader: byIds(leader) });
      await readable.check(recent);
      const titulos = recent.filter((r) => readable.can(r.id)).map((r) => r.titulo);
      const input: AgentInput = {
        lider: boss,
        persona: who,
        hoy: todayYmd(new Date(deps.now())),
        mensajes,
        items: [...new Set([...(request?.items ?? []), ...(message?.items ?? [])])],
        ...(request ? { pendiente: request.text } : {}),
        ...(waiting ? { esperando: await readable.clean(waiting.body.detail) } : {}),
        criterios: ownCriteria(rule.criterios),
        criteriosTask: ownCriteria(rule.criteriosTask),
        conTasks: rule.conTasks,
        titulos,
        reglas: rule.reglas,
        sprint: rule.sprint,
        etiquetas: rule.etiquetas,
      };
      /** Lo que falla en Azure se le dice al asistente para que lo corrija; una falla nuestra se registra. */
      const tried = async <T>(fn: () => Promise<T>): Promise<T | { error: string }> => {
        try {
          return await fn();
        } catch (e) {
          if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "falló una consulta al atender una solicitud");
          return { error: isExpected(e) ? (e as Error).message : "Azure no respondió." };
        }
      };
      const brief = (r: { id: number; tipo: string; titulo: string; estado: string; persona: string; sprint: string; hu?: number; entrega?: string }) => ({ id: r.id, tipo: r.tipo, titulo: r.titulo, estado: r.estado, persona: r.persona, sprint: r.sprint, ...(r.hu ? { hu: r.hu } : {}), ...(r.entrega ? { entrega: r.entrega } : {}) });
      /** De lo que quien pide no puede leer, solo el número. */
      const shown = (r: Parameters<typeof brief>[0]) => (readable.can(r.id) ? brief(r) : { id: r.id, reservado: true });
      const kit: Kit = {
        buscar: (q) =>
          tried(async () => {
            const flag = (k: string, v?: string) => (v?.trim() ? [`--${k}=${v.trim()}`] : []);
            const rows = await azure.find(leader, q.ids?.length ? [`--ids=${q.ids.join(",")}`, "--state=todos"] : [...flag("text", q.texto), ...flag("type", q.tipo), ...flag("state", q.estado), ...flag("person", q.persona), ...flag("sprint", q.sprint)]);
            const top = rows.slice(0, 40);
            await readable.check(top);
            // Lo que no puede leer no sale en una búsqueda, ni cuántos hay; si dio el número, se ve que está reservado.
            if (q.ids?.length) return { items: top.map(shown) };
            return { items: top.filter((r) => readable.can(r.id)).map(brief), ...(reads ? {} : { nota: `${who} no tiene su Azure en Linky: solo sale lo que tiene asignado. Si lo que pide no está aquí, déjaselo a ${boss}.` }) };
          }),
        ver: (id) =>
          tried(async () => {
            const it = await azure.item(leader, id);
            const tasks = (it.tasks ?? []).slice(0, 40);
            await readable.check([it, ...tasks]);
            if (!readable.can(it.id)) return shown(it);
            const desc = it.campos.find((c) => c.referencia === "System.Description")?.valor ?? "";
            return { ...brief(it), etiquetas: it.etiquetas, descripcion: desc.slice(0, 4_000), tasks: tasks.map(shown) };
          }),
        sprints: () => tried(() => azure.sprints(leader)),
        async proponer({ acciones, borrar, resumen }) {
          if (!acciones.length && !borrar.length) return { lista: false, motivos: ["La propuesta está vacía."] };
          const ready = acciones.map((x) => prepare(x, rule, leader, accounts));
          await readable.ids([...borrar, ...ready.flatMap((x) => [x.hu, x.feature, ...((x.ids as unknown[] | undefined) ?? [])]).map(Number).filter(Number.isInteger)]);
          const bins: Array<{ id: number; snapshot: string; lines: string[] }> = [];
          /** Por qué no se pudo, sin nada reservado: también cuentan las Tasks que van con su HU. */
          const why = async (texts: string[]) => {
            const parents = ready.filter((x) => x.con_tasks).flatMap((x) => (x.ids as number[] | undefined) ?? []);
            // Si no se puede saber qué Tasks van, no se cuenta el motivo.
            const kids = parents.length > 10 ? null : await Promise.all(parents.map((i) => azure.item(leader, i).then((it) => (it.tasks ?? []).map((t) => t.id)))).catch(() => null);
            if (!kids) return [`Azure no lo deja preparar así con sus Tasks: prueba sin ellas${parents.length > 10 ? " o de a menos HU" : ""}.`];
            await readable.ids(kids.flat());
            return readable.clean(texts);
          };
          for (const id of [...new Set(borrar)]) {
            const t = await tried(() => azure.trash(leader, id));
            if ("error" in t) return { lista: false, motivos: await why([`#${id}: ${t.error}`]) };
            bins.push({ id, ...t });
          }
          const p = ready.length ? await tried(() => azure.preview(leader, ready)) : null;
          if (p && "error" in p) return { lista: false, motivos: await why([p.error]) };
          if (p && !p.plan) return { lista: false, motivos: p.blocked.length ? await why(p.blocked) : ["En Azure ya está así: no hay nada que cambiar."] };
          const kinds = new Set(ready.map((x) => x.accion));
          const tasks = kinds.size === 1 && kinds.has("crear_task") && !bins.length;
          // Sin esperar permiso solo van Tasks nuevas a nombre de quien pide, en una HU abierta.
          const solo = tasks && acciones.every((x) => !personOf(x) || SELF.test(personOf(x))) && (await Promise.all(ready.map((x) => azure.openHu(leader, Number(x.hu)).catch(() => null)))).every(Boolean);
          if (proposal?.plan) await dropPlan(proposal.plan.file);
          proposal = {
            plan: p?.plan ?? null,
            borrar: bins.map(({ id, snapshot }) => ({ id, snapshot })),
            lines: [...(p?.plan?.lines ?? []), ...bins.flatMap((b) => b.lines), ...(p?.plan?.avisos ?? [])],
            resumen: resumen.trim().replace(/[.\s]+$/, ""),
            tasks,
            cambio: !tasks && !(ready.length === 1 && !bins.length && (kinds.has("crear_hu") || kinds.has("clonar"))),
            solo,
          };
          return { lista: true };
        },
      };

      const end = await think(model, input, kit);
      if (end.tipo === "callar") return;
      /** Lo escribió el modelo y lo lee otra persona: si no pasa la revisión, va el texto fijo. */
      const checked = async (text: string, fixed: string) => (text.trim() && (!deps.uso || (await deps.uso.revisar(leader.id, text, "Mensaje a otra persona")) !== "danino") ? text.trim() : fixed);

      if (end.tipo === "responder") {
        const text = await checked(end.texto, "Cuéntame qué necesitas y lo dejo preparado.");
        if (request) await say(text);
        else await people.sendAuto(leader, from, text);
        if (end.retira && request) {
          if (waiting) await discard(leader, waiting);
          await people.requests.settle(from, request.id, "retirada", undefined, true).catch((e: unknown) => {
            if (!isExpected(e)) throw e;
          });
        }
        return;
      }
      if (end.tipo === "preguntar") {
        if (before.filter((r) => r.body.pregunta).length < MAX_ASKS) {
          const text = await checked(end.texto, "¿Me cuentas un poco más de lo que necesitas?");
          await say(text);
          return finish("hecha", { detail: [`A ${who} se le preguntó: ${text}`], pregunta: true }, true);
        }
        await say(`Se lo dejé a ${boss} para que lo vea directamente contigo.`);
        return finish("nada", { detail: [`${who} pide algo que no quedó claro después de ${MAX_ASKS} preguntas. Te espera en Mensajes.`] });
      }
      const p = proposal as Proposal | null;
      if (end.tipo === "dejar" || !p) {
        const motivo = end.tipo === "dejar" ? end.motivo.trim() : "";
        await say(await checked(end.tipo === "dejar" ? end.texto : "", `Esto lo tiene que ver ${boss}: le quedó en sus mensajes.`));
        return finish("nada", { detail: [`${motivo || `${who} pide algo que no se pudo preparar.`} Te espera en Mensajes.`] });
      }

      // Una propuesta nueva reemplaza a la que esperaba.
      if (waiting) await discard(leader, waiting);
      const unassigned = p.plan?.sinPersona.length ? (rule.sinCuenta === "lider" ? `a nombre de ${boss}, porque no encontré tu cuenta en Azure` : "sin asignar, porque no encontré tu cuenta en Azure") : "";
      const twin = p.plan?.avisos.find((x) => /^Ya existe/.test(x)) ?? (p.plan && (await azure.check(leader, p.plan.file)) === "sin_revisar" ? "No se pudo revisar su contenido en este momento." : undefined);
      const kind = { ...(p.tasks ? { tasks: true } : {}), ...(p.cambio ? { cambio: true } : {}) };
      if (p.solo && p.plan && rule.modo === "crear" && !twin) {
        const r = await azure.apply(leader, p.plan.file, p.plan.snapshot);
        await close(leader, from, (await open()).id, r, { ...kind, unassigned });
        return finish(r.resultados.every((x) => x.ok) ? "hecha" : "fallida", { detail: [...outcomeOf(r), ...(p.plan.sinPersona.length ? p.plan.avisos.filter((x) => / en Azure/.test(x)) : [])] });
      }
      const what = await checked(p.resumen, "lo que pediste");
      await say(`Dejé listo: ${what}${unassigned ? ` (quedará ${unassigned})` : ""}. Falta que ${boss} lo apruebe; te aviso cuando quede en Azure.`);
      return finish("espera", {
        detail: [...p.lines, ...(rule.reglas.puede.pestana && !p.cambio ? tabNote() : [])],
        ...(p.plan ? { file: p.plan.file, snapshot: p.plan.snapshot } : {}),
        ...(p.borrar.length ? { borrar: p.borrar } : {}),
        ...kind,
        ...(unassigned ? { unassigned } : {}),
        why: twin ?? `${who} lo pidió en Mensajes.`,
      });
    } catch (e) {
      const left = (proposal as Proposal | null)?.plan;
      if (left) await dropPlan(left.file);
      if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "no se pudo atender una solicitud");
      return notNow(`No se pudo preparar lo que pide ${who}: ${isExpected(e) ? (e as Error).message : "la inteligencia artificial no respondió"}. Te espera en Mensajes.`);
    }
  }

  /** La propuesta que esperaba ya no va: se quita su permiso pendiente. */
  async function discard(leader: UserRow, run: RunRow): Promise<void> {
    const { file, snapshot: _s, borrar: _b, ...body } = run.body;
    if (!(await store.updateRun(leader.id, run.id, "espera", "descartada", { ...body, detail: [...body.detail, "La reemplazó lo que la persona escribió después."] }))) return;
    if (file) await dropPlan(file);
  }

  /** Lo que dirá la vista previa si la persona aún no tiene pestaña en el plan. */
  const tabNote = () => (deps.ensureTab ? ["Si aún no tiene pestaña en el plan del área, se le crea desde la pestaña modelo."] : []);

  /**
   * Ya en Azure: la solicitud queda hecha y la persona recibe el número y el enlace; lo que no quedó, se le dice. `tasks`:
   * pidió Tasks. `cambio`: cambios o varias cosas a la vez. `unassigned`: por qué no quedó a su nombre.
   */
  async function close(leader: UserRow, from: UserRow, requestId: string, r: AzureApplied, body: Pick<RunBody, "tasks" | "cambio" | "unassigned"> = {}): Promise<void> {
    const boss = nameOf(leader);
    const good = r.resultados.filter((x) => x.ok);
    const failed = r.resultados.find((x) => !x.ok);
    if (!good.length) {
      await tell(leader, from, requestId, `No se pudo hacer en Azure: ${failed?.detalle ?? "Azure no respondió"}. Le quedó a ${boss} en sus mensajes.`);
      return;
    }
    const ids = [...new Set(good.flatMap((x) => (x.id ? [x.id] : [])))];
    // Sus reglas dejan crear la pestaña del plan de quien pide: si aún no tiene, la recibe.
    const rule = !body.cambio && ids.length && deps.ensureTab ? await ruleFor(leader, from) : null;
    if (rule && requestStep(rule)?.reglas.puede.pestana) {
      const tab = await deps.ensureTab!(leader, from).catch(() => null);
      if (tab) await people.sendAuto(leader, from, `${boss} te creó tu pestaña «${tab}» en el plan del área: se mantiene con tus HU y Tasks.`);
    }
    const note = `${body.unassigned ? ` Quedó ${body.unassigned}: ${boss} te la puede asignar.` : ""}${failed ? ` No quedó todo: ${failed.detalle}. ${boss} lo revisa.` : ""}`;
    const names = ids.map((i) => `#${i}`).join(", ");
    const more = good.length - 1;
    const [answer, text] = body.cambio
      ? [`Hecho en Azure${names ? `: ${names}` : ""}.`, `Listo, ya quedó en Azure: ${good.map((x) => x.detalle).join("; ")}.`]
      : body.tasks
        ? [ids.length > 1 ? `Tasks ${names} creadas.` : `Task ${names} creada.`, ids.length > 1 ? `Listo: tus Tasks son ${names}.` : `Listo: tu Task es la ${names}${linkOf(r, ids[0])}.`]
        : [`HU #${ids[0]} creada.`, `Listo: tu HU es la #${ids[0]}${more ? `, con ${more} Task${more === 1 ? "" : "s"}` : ""}${linkOf(r, ids[0])}.`];
    await settled(leader, requestId, answer);
    await tell(leader, from, requestId, `${text}${note}`, body.tasks || body.cambio ? ids.slice(0, 20) : ids.slice(0, 1));
  }
  /** « (enlace)» del item en Azure, si vino. */
  const linkOf = (r: AzureApplied, id: number) => {
    const url = r.resultados.find((x) => x.id === id)?.url;
    return url ? `: ${url}` : "";
  };

  const settled = (leader: UserRow, requestId: string, answer: string) =>
    people.requests.settle(leader, requestId, "hecha", answer, true).catch((e: unknown) => {
      if (!isExpected(e)) throw e; // ya estaba resuelta
    });

  // Una a la vez entre las mismas dos personas: lo que responde no se cruza con lo anterior. Personas distintas no se esperan.
  const queue = new Map<string, Promise<unknown>>();
  const newest = new Map<string, string>();
  const inOrder = (leader: UserRow, from: UserRow, fn: () => Promise<void>) => {
    const key = `${leader.id}:${from.id}`;
    const next: Promise<unknown> = (queue.get(key) ?? Promise.resolve())
      .then(() => (deps.stopped() ? undefined : fn()))
      .catch((e: unknown) => deps.log?.warn({ err: (e as Error).message }, "no se pudo atender una solicitud"))
      .finally(() => queue.get(key) === next && queue.delete(key));
    queue.set(key, next);
    void deps.track(next);
  };
  const pendingOf = async (leader: UserRow, from: UserRow) => (await store.requests(leader.id, "recibidas")).find((r) => r.fromUser === from.id && r.status === "pendiente") ?? null;

  people.incoming.attends = async (leader, from) => Boolean(await ruleFor(leader, from));
  people.incoming.rules = async (leader, from) => {
    const a = await ruleFor(leader, from);
    const h = a && requestStep(a);
    if (!a || !h) return null;
    return { automatizacion: a.body.nombre, criterios: ownCriteria(h.criterios), criteriosTask: ownCriteria(h.criteriosTask), modo: h.modo, sprint: h.sprint, etiquetas: h.etiquetas, reglas: h.reglas };
  };
  people.incoming.request = (leader, from, request) => inOrder(leader, from, () => attend(leader, from, request));
  people.incoming.message = (leader, from, message) => {
    const key = `${leader.id}:${from.id}`;
    newest.set(key, message.id);
    inOrder(leader, from, async () => {
      // Varios mensajes seguidos se atienden juntos, con el último.
      if (newest.get(key) !== message.id) return;
      newest.delete(key);
      if (await ruleFor(leader, from)) await attend(leader, from, await pendingOf(leader, from), message);
    });
  };

  return { close };
}
