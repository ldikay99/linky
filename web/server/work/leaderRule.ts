/**
 * Atiende las solicitudes que le llegan a un líder con su propia regla: si cumple los criterios, la HU (o la Task dentro de
 * una HU que ya existe) se crea, o queda lista para que el líder la apruebe, a nombre de quien la pidió; si falta algo, se lo pregunta a la persona en el mismo chat y
 * vuelve a revisar cuando responde. Lo que pide otra cosa o no se pudo resolver le queda al líder en Mensajes.
 * Las «Reglas para la IA» del líder dicen qué sabe, qué puede proponer (crear o clonar una HU, crear Tasks; nunca borrar) y con
 * qué formato; lo que sus reglas no dejan, le queda al líder. Si lo permiten, quien pide sin tener pestaña en el plan del área
 * recibe la suya, copiada de la pestaña modelo. Si la solicitud llegó por Google Chat, lo que se le responde le llega también en
 * su hilo (`echo`).
 *
 * Antes de gastar el modelo se revisa lo que no depende de él: que el líder tenga Azure listo para escribir. La HU va a nombre
 * de quien pidió según su cuenta en Azure (la que vinculó el admin, la de su propia configuración, su correo o su nombre);
 * si no aparece, queda sin asignar o a nombre del líder, según su regla, y se le dice. Lo que se le responde dice lo que de
 * verdad pasó: creada (con número y enlace), esperando al líder, o que no se pudo y por qué.
 */
import { stripDates } from "../../../agent/lib/planning/noDates.js";
import type { LanguageModel } from "ai";
import type { AzureApplied } from "../../shared/protocol.js";
import { roleCan } from "../../shared/roles.js";
import type { AiRules, AutomationStep, RunStatus } from "../../shared/work.js";
import { parseHuTitle } from "../../../agent/lib/azure/ceco.js";
import { todayYmd } from "../../../agent/lib/planning/dates.js";
import type { Ai } from "../ai/providers.js";
import { isExpected } from "../errors.js";
import type { RequestRow, Store, UserRow } from "../store/db.js";
import type { AutomationRow, RunBody } from "../store/work.js";
import type { Uso } from "../uso/index.js";
import { outcomeOf, type azureWork } from "./azureWork.js";
import type { People } from "./people.js";
import { judge, type RuleInput, type Verdict } from "./requestRule.js";
import { inForce } from "./when.js";

/**
 * El CECO y el servicio de una HU pedida: los de las reglas del líder mandan; si no los fijan, los que dijo la persona. Con CECO,
 * el título lo arma manage.ts con el formato del área: si el modelo ya lo escribió con ese formato, se toma solo su tema (su
 * consecutivo no se inventa). Un título ya armado sin servicio ni Feature conocidos se deja como está: no hay de dónde sacar
 * el código de servicio.
 */
export function huArea(formato: AiRules["formato"], v: Pick<Verdict, "titulo" | "ceco" | "servicio">): { ceco?: string; servicio?: string; titulo?: string } {
  // «N/A», «ninguno», «-»…: no es un dato, no arma título.
  const real = (x?: string | null) => (x?.trim() && !/^(n\/?a|na|no aplica|ningun[oa]?|sin|none|-+|\?+)$/i.test(x.trim()) ? x.trim() : undefined);
  const ceco = formato.ceco.trim() || real(v.ceco);
  const servicio = formato.feature ? undefined : real(v.servicio);
  const parsed = ceco ? parseHuTitle(v.titulo.trim()) : null;
  // Ya armado (también con un código que no es de dos letras) y sin de dónde sacar el servicio: como lo escribió.
  if (ceco && /^HU[_-][\d.]+_[A-Z]{2,5}_\d{3}_/i.test(v.titulo.trim()) && (!parsed || (!servicio && !formato.feature))) return {};
  return { ...(ceco ? { ceco: ceco.slice(0, 120) } : {}), ...(servicio ? { servicio: servicio.slice(0, 300) } : {}), ...(parsed?.resto.trim() ? { titulo: parsed.resto.trim().slice(0, 250) } : {}) };
}

/** Cuántas veces se le pregunta a una persona por la misma solicitud antes de dejársela al líder. */
const MAX_ASKS = 4;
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
  judge?: (model: LanguageModel, input: RuleInput) => Promise<Verdict>;
  log?: { warn(o: unknown, msg: string): void };
  uso?: Uso;
  /** Crea la pestaña del plan de la persona si aún no tiene. El nombre de la pestaña, o null si ya tenía o no se pudo. */
  ensureTab?: (leader: UserRow, from: UserRow) => Promise<string | null>;
  /** Lo que se le dice a quien pidió algo, también donde lo pidió (p. ej. su hilo de Google Chat). */
  echo?: (leader: UserRow, requestId: string, text: string) => Promise<void>;
};

export function leaderRule(deps: RuleDeps) {
  const { store, people, azure, report } = deps;
  const decide = deps.judge ?? judge;
  /** Le escribe a quien pidió algo en Mensajes y, si lo pidió por otro lado, también allá. */
  const tell = async (leader: UserRow, from: UserRow, requestId: string, text: string, items?: number[]) => {
    await people.sendAuto(leader, from, text, items);
    await deps.echo?.(leader, requestId, text).catch(() => undefined);
  };

  /** La regla activa y vigente para esta persona: primero la que la nombra, luego la de todo el equipo. */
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

  async function attend(leader: UserRow, from: UserRow, request: RequestRow): Promise<void> {
    const a = await ruleFor(leader, from);
    const rule = a && requestStep(a);
    if (!a || !rule) return;
    const finish = async (status: RunStatus, body: RunBody, quiet = false) => {
      const run = await store.addRun(leader.id, a.id, status, { personId: from.id, requestId: request.id, ...body });
      await store.audit(leader.id, "automation.request", status);
      await report(leader, a, { status, body, quiet }, run.id);
    };
    const before = (await store.runs(leader.id, { automationId: a.id, limit: 60 })).filter((r) => r.body.requestId === request.id);
    if (before.some((r) => r.status === "espera")) return; // ya hay una HU lista esperando al líder
    /** No se revisó: se le dice a la persona, sin culpas ni detalles del líder, y le queda a él. */
    const notNow = async (why: string) => {
      await tell(leader, from, request.id, `Linky no pudo revisar tu solicitud ahora. Le quedó a tu líder en sus mensajes y te responde.`);
      return finish("fallida", { detail: [why] });
    };
    // Lo que no depende del modelo va primero: sin Azure listo no se gasta.
    const missing = await azure.missing(leader);
    if (missing) {
      await tell(leader, from, request.id, "Linky no pudo revisar tu solicitud: tu líder aún no termina de configurar Azure en Linky. Le quedó en sus mensajes y te responde.");
      return finish("fallida", { detail: [`La solicitud de ${nameOf(from)} te espera en Mensajes. ${missing}`] });
    }
    const model = deps.ai.modelFor?.(leader.id, "chat") ?? deps.ai.model;
    if (!model) return notNow(`No hay una inteligencia artificial conectada: la solicitud de ${nameOf(from)} te espera en Mensajes.`);
    if (deps.uso && !(await deps.uso.empezar(leader.id))) return notNow(`Llegaste a tu tope de uso del asistente por hoy: la solicitud de ${nameOf(from)} te espera en Mensajes.`);
    try {
      const talk = (await store.messages(leader.id, from.id, { limit: 30 })).filter((m) => m.createdAt >= request.createdAt && m.requestId !== request.id && (m.fromUser === from.id || m.auto)).reverse();
      const mensajes: RuleInput["mensajes"] = [{ de: "persona", texto: request.text }, ...talk.map((m) => ({ de: m.fromUser === from.id ? ("persona" as const) : ("linky" as const), texto: m.text }))];
      const titulos = await azure.find(leader, ["--type=hu", "--state=todos", "--days=60"]).then((r) => r.slice(0, 8).map((x) => x.titulo), () => []);
      const reglas = rule.reglas;
      const v = await decide(model, { criterios: rule.criterios, criteriosTask: rule.criteriosTask, hoy: todayYmd(new Date(deps.now())), items: request.items, conTasks: rule.conTasks, persona: nameOf(from), titulos, mensajes, reglas, sprint: rule.sprint, etiquetas: rule.etiquetas });
      const task = v.pide === "task";
      const clone = v.pide === "clonar";
      // Lo que sus reglas no dejan a la IA le queda al líder.
      const allowed = v.pide === "hu" ? reglas.puede.crearHu : task ? reglas.puede.crearTask && Boolean(rule.criteriosTask) : clone ? reglas.puede.clonarHu : false;
      if (!allowed) return finish("nada", { detail: [`${nameOf(from)} pide ${task ? "una Task en una HU que ya existe" : clone ? "clonar una HU" : v.pide === "hu" ? "una HU nueva, que tus reglas no dejan crear a la IA" : "otra cosa, no una HU nueva"}: te espera en Mensajes.`] }, true);
      // La HU de una Task (o la que se clona) la confirma Azure con el alcance del líder: un número que no es suyo, o no es una HU abierta, no sirve.
      const huId = (task || clone) && v.hu ? v.hu : null;
      const hu = huId && v.cumple ? await azure.openHu(leader, huId) : null;
      const noHu = (task || clone) && v.cumple && !hu;
      if (noHu) v.pregunta = huId ? `No encontré una HU abierta con el número ${huId}. ${clone ? "¿Cuál HU se copia?" : "¿En cuál HU va la Task?"}` : clone ? "¿Cuál HU se copia? Escríbeme su número." : "¿En cuál HU va la Task? Escríbeme su número.";
      if (!v.cumple || noHu || (task ? !v.tasks.some((t) => t.titulo.trim()) : !clone && !v.titulo.trim())) {
        const falta = v.falta.join("; ") || (noHu ? (clone ? "la HU que se copia" : "la HU donde va la Task") : "completar los criterios");
        if (before.length >= MAX_ASKS) return finish("fallida", { detail: [`Después de ${before.length} intentos, a la solicitud de ${nameOf(from)} todavía le falta: ${falta}.`] });
        // Lo escribió el modelo y lo lee otra persona: sin revisar, va la pregunta fija.
        if (!noHu && deps.uso && (await deps.uso.revisar(leader.id, v.pregunta.trim() || falta, "Mensaje a otra persona")) !== "bien") v.pregunta = "A tu solicitud le falta información. Tu líder te cuenta qué necesita.";
        await tell(leader, from, request.id, v.pregunta.trim() || `Para crearla falta: ${falta}.`);
        return finish("hecha", { detail: [`A la solicitud de ${nameOf(from)} le falta: ${falta}. Linky ya se lo preguntó.`] }, true);
      }
      const tasks = task || rule.conTasks ? v.tasks.filter((t) => t.titulo.trim()).slice(0, 20).map((t) => ({ titulo: t.titulo.trim().slice(0, 250), ...(t.descripcion.trim() ? { descripcion: t.descripcion } : {}), ...(t.horas ? { estimado: t.horas } : {}), ...(task && t.dia && /^\d{4}-\d{2}-\d{2}$/.test(t.dia) ? { dia: t.dia } : {}) })) : [];
      const what = task ? (tasks.length > 1 ? "Las Tasks" : "La Task") : clone ? "La copia de la HU" : "La HU";
      const many = task && tasks.length > 1;
      const tags = rule.etiquetas.length ? { etiquetas: rule.etiquetas } : {};
      // El formato del área: el CECO y el servicio que fijan las reglas del líder (mandan) o, si no, los que dijo la persona.
      const area = huArea(reglas.formato, v);
      // A nombre de quien pidió, por la primera forma suya que aparezca en Azure; si ninguna, como diga la regla, sin fallar.
      const [first, ...rest] = await accountsOf(from);
      const who = first ? { persona: first, ...(rest.length ? { persona_alternativas: rest } : {}), si_no_esta: rule.sinCuenta === "lider" ? "yo" : "nadie" } : {};
      const { plan, blocked } = await azure.preview(leader, [
        task
          ? { accion: "crear_task", hu: hu!.id, tasks, ...who, ...tags }
          : clone
            ? { accion: "clonar", ids: [hu!.id], ...(v.titulo.trim() ? { titulo: v.titulo.trim().slice(0, 250) } : {}), ...who, sprint: rule.sprint, ...tags }
            : { accion: "crear_hu", titulo: area.titulo ?? v.titulo.trim().slice(0, 250), descripcion: stripDates(v.descripcion), ...who, sprint: rule.sprint, ...tags, ...(reglas.formato.feature ? { feature: reglas.formato.feature } : {}), ...(area.ceco ? { ceco: area.ceco } : {}), ...(area.servicio ? { servicio: area.servicio } : {}), ...(tasks.length ? { tasks } : {}) },
      ]);
      const lower = `${what.charAt(0).toLowerCase()}${what.slice(1)}`;
      if (!plan) {
        const why = blocked.join(" ") || "Azure no devolvió nada que crear.";
        await tell(leader, from, request.id, `Tu solicitud cumple lo que pide tu líder, pero Linky no pudo prepararla en Azure: ${why} Le quedó a tu líder en sus mensajes para crearla él.`);
        return finish("fallida", { detail: [`La solicitud de ${nameOf(from)} cumple, pero ${lower} no se ${many ? "pudieron" : "pudo"} preparar: ${why}`] });
      }
      // Sin su cuenta en Azure: queda sin asignar o a nombre del líder, y se dice a los dos.
      const unassigned = plan.sinPersona.length ? (rule.sinCuenta === "lider" ? "a nombre de tu líder, porque no encontré tu cuenta en Azure" : "sin asignar, porque no encontré tu cuenta en Azure") : "";
      const twin = plan.avisos.find((x) => /^Ya existe/.test(x)) ?? ((await azure.check(leader, plan.file)) === "sin_revisar" ? "No se pudo revisar su contenido en este momento." : undefined);
      // Crear o clonar una HU siempre lo aprueba el líder: queda lista y él solo da el permiso. Solo una Task se crea sola en modo «crear».
      if (rule.modo === "preparar" || twin || !task) {
        await tell(leader, from, request.id, `Tu solicitud ya tiene todo. ${what} ${many ? "quedaron listas y esperan" : "quedó lista y espera"} el permiso de tu líder para crearse en Azure${unassigned ? `; ${many ? "quedarán" : "quedará"} ${unassigned}` : ""}. Te aviso cuando quede.`);
        return finish("espera", { detail: [...plan.lines, ...plan.avisos, ...(reglas.puede.pestana ? await tabNote(leader, from) : [])], file: plan.file, snapshot: plan.snapshot, ...(task ? { tasks: true } : {}), ...(unassigned ? { unassigned } : {}), why: twin ?? `${nameOf(from)} pidió ${task ? "una Task" : clone ? "clonar una HU" : "una HU"} y cumple tus criterios.` });
      }
      const r = await azure.apply(leader, plan.file, plan.snapshot);
      await close(leader, from, request.id, r, task, unassigned);
      return finish(r.resultados.every((x) => x.ok) ? "hecha" : "fallida", { detail: [...outcomeOf(r), ...(plan.sinPersona.length ? plan.avisos.filter((x) => / en Azure/.test(x)) : [])] });
    } catch (e) {
      if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "no se pudo revisar una solicitud");
      await tell(leader, from, request.id, "Linky no pudo terminar de revisar tu solicitud. Le quedó a tu líder en sus mensajes y te responde.").catch(() => undefined);
      return finish("fallida", { detail: [`No se pudo revisar la solicitud de ${nameOf(from)}: ${isExpected(e) ? (e as Error).message : "la inteligencia artificial no respondió"}. Te espera en Mensajes.`] });
    }
  }

  /** Lo que dirá la vista previa si la persona aún no tiene pestaña en el plan. */
  const tabNote = async (_leader: UserRow, _from: UserRow) => (deps.ensureTab ? ["Si aún no tiene pestaña en el plan del área, se le crea desde la pestaña modelo."] : []);

  /**
   * Ya en Azure: la solicitud queda hecha y la persona recibe el número y el enlace; lo que no quedó, se le dice. `tasks`:
   * pidió Tasks, no una HU. `unassigned`: por qué no quedó a su nombre.
   */
  async function close(leader: UserRow, from: UserRow, requestId: string, r: AzureApplied, tasks = false, unassigned = ""): Promise<void> {
    const failed = r.resultados.find((x) => !x.ok);
    const note = unassigned ? ` Quedó ${unassigned}: tu líder te la puede asignar.` : "";
    const made = r.resultados.flatMap((x) => (x.ok && x.id ? [x.id] : []));
    // Sus reglas dejan crear la pestaña del plan de quien pide: si aún no tiene, la recibe.
    const rule = made.length && deps.ensureTab ? await ruleFor(leader, from) : null;
    if (rule && requestStep(rule)?.reglas.puede.pestana) {
      const tab = await deps.ensureTab!(leader, from).catch(() => null);
      if (tab) await people.sendAuto(leader, from, `Tu líder te creó tu pestaña «${tab}» en el plan del área: Linky la mantiene con tus HU y Tasks.`);
    }
    const missed = failed ? ` No quedó todo: ${failed.detalle}. Tu líder lo revisa.` : "";
    if (tasks) {
      if (!made.length) {
        if (failed) await tell(leader, from, requestId, `No se pudo crear en Azure: ${failed.detalle}. Le quedó a tu líder en sus mensajes y te responde.`);
        return;
      }
      const ids = made.map((i) => `#${i}`).join(", ");
      const link = made.length === 1 ? linkOf(r, made[0]) : "";
      await settled(leader, requestId, made.length > 1 ? `Tasks ${ids} creadas.` : `Task ${ids} creada.`);
      await tell(leader, from, requestId, `${made.length > 1 ? `Listo: tus Tasks son ${ids}.` : `Listo: tu Task es la ${ids}${link}.`}${note}${missed}`, made.slice(0, 20));
      return;
    }
    const hu = r.resultados[0];
    if (!hu?.ok || !hu.id) {
      await tell(leader, from, requestId, `No se pudo crear la HU en Azure: ${hu?.detalle ?? "Azure no respondió"}. Le quedó a tu líder en sus mensajes y te responde.`);
      return;
    }
    const more = r.resultados.slice(1).filter((x) => x.ok).length;
    await settled(leader, requestId, `HU #${hu.id} creada.`);
    await tell(leader, from, requestId, `Listo: tu HU es la #${hu.id}${more ? `, con ${more} Task${more === 1 ? "" : "s"}` : ""}${linkOf(r, hu.id)}.${note}${missed}`, [hu.id]);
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

  // Una solicitud a la vez por líder: la respuesta de la persona no se cruza con la revisión anterior.
  const queue = new Map<string, Promise<unknown>>();
  const inOrder = (leaderId: string, fn: () => Promise<void>) => {
    const next = (queue.get(leaderId) ?? Promise.resolve())
      .then(() => (deps.stopped() ? undefined : fn()))
      .catch((e: unknown) => deps.log?.warn({ err: (e as Error).message }, "no se pudo atender una solicitud"));
    queue.set(leaderId, next);
    void deps.track(next);
  };

  people.incoming.attends = async (leader, from) => Boolean(await ruleFor(leader, from));
  people.incoming.rules = async (leader, from) => {
    const a = await ruleFor(leader, from);
    const h = a && requestStep(a);
    if (!a || !h) return null;
    return { automatizacion: a.body.nombre, criterios: h.criterios, criteriosTask: h.criteriosTask, modo: h.modo, sprint: h.sprint, etiquetas: h.etiquetas, reglas: h.reglas };
  };
  people.incoming.request = (leader, from, request) => inOrder(leader.id, () => attend(leader, from, request));
  people.incoming.message = (leader, from) =>
    inOrder(leader.id, async () => {
      // Responde a lo que Linky le preguntó: se revisa otra vez la solicitud que sigue pendiente.
      const pending = (await store.requests(leader.id, "recibidas")).find((r) => r.fromUser === from.id && r.status === "pendiente");
      const a = pending && (await ruleFor(leader, from));
      if (a && (await store.runs(leader.id, { automationId: a.id, limit: 60 })).some((r) => r.body.requestId === pending.id && r.status === "hecha")) await attend(leader, from, pending);
    });

  return { close };
}
