/**
 * Atiende las solicitudes que le llegan a un líder con su propia regla: si cumple los criterios, la HU se crea (o queda
 * lista para que él la apruebe) a nombre de quien la pidió; si falta algo, se lo pregunta a la persona en el mismo chat y
 * vuelve a revisar cuando responde. Lo que no es una HU nueva o no se pudo resolver le queda al líder en Mensajes.
 */
import type { LanguageModel } from "ai";
import type { AzureApplied } from "../../shared/protocol.js";
import { roleCan } from "../../shared/roles.js";
import type { RunStatus } from "../../shared/work.js";
import type { Ai } from "../ai/providers.js";
import { isExpected } from "../errors.js";
import type { RequestRow, Store, UserRow } from "../store/db.js";
import type { AutomationRow, RunBody } from "../store/work.js";
import { outcomeOf, type azureWork } from "./azureWork.js";
import type { People } from "./people.js";
import { judge, type RuleInput, type Verdict } from "./requestRule.js";
import { inForce } from "./when.js";

/** Cuántas veces se le pregunta a una persona por la misma solicitud antes de dejársela al líder. */
const MAX_ASKS = 4;
const nameOf = (u: UserRow) => u.name || u.email || "la persona";

export type RuleDeps = {
  store: Store;
  people: People;
  ai: Ai;
  azure: ReturnType<typeof azureWork>;
  report: (leader: UserRow, a: AutomationRow, d: { status: RunStatus; body: RunBody; quiet?: boolean }) => Promise<void>;
  track: <T>(p: Promise<T>) => Promise<T>;
  stopped: () => boolean;
  now: () => number;
  judge?: (model: LanguageModel, input: RuleInput) => Promise<Verdict>;
  log?: { warn(o: unknown, msg: string): void };
};

export function leaderRule(deps: RuleDeps) {
  const { store, people, azure, report } = deps;
  const decide = deps.judge ?? judge;

  /** La regla activa y vigente para esta persona: primero la que la nombra, luego la de todo el equipo. */
  async function ruleFor(leader: UserRow, from: UserRow): Promise<AutomationRow | null> {
    if (!roleCan(leader.role).teamView) return null;
    const rules = (await store.automations(leader.id)).flatMap((a) => (a.body.activa && a.body.hacer.tipo === "solicitud" && inForce(a.body, deps.now()) ? [{ a, personas: a.body.hacer.personas }] : []));
    return (rules.find((r) => r.personas.includes(from.id)) ?? rules.find((r) => !r.personas.length))?.a ?? null;
  }

  async function attend(leader: UserRow, from: UserRow, request: RequestRow): Promise<void> {
    const a = await ruleFor(leader, from);
    if (!a || a.body.hacer.tipo !== "solicitud") return;
    const rule = a.body.hacer;
    const finish = async (status: RunStatus, body: RunBody, quiet = false) => {
      await store.addRun(leader.id, a.id, status, { personId: from.id, requestId: request.id, ...body });
      await store.audit(leader.id, "automation.request", status);
      await report(leader, a, { status, body, quiet });
    };
    const model = deps.ai.modelFor?.(leader.id, "chat") ?? deps.ai.model;
    if (!model) return finish("fallida", { detail: [`No hay una inteligencia artificial conectada: la solicitud de ${nameOf(from)} te espera en Mensajes.`] });
    const before = (await store.runs(leader.id, { automationId: a.id, limit: 60 })).filter((r) => r.body.requestId === request.id);
    if (before.some((r) => r.status === "espera")) return; // ya hay una HU lista esperando al líder
    try {
      const talk = (await store.messages(leader.id, from.id, { limit: 30 })).filter((m) => m.createdAt >= request.createdAt && m.requestId !== request.id && (m.fromUser === from.id || m.auto)).reverse();
      const mensajes: RuleInput["mensajes"] = [{ de: "persona", texto: request.text }, ...talk.map((m) => ({ de: m.fromUser === from.id ? ("persona" as const) : ("linky" as const), texto: m.text }))];
      const titulos = await azure.find(leader, ["--type=hu", "--state=todos", "--days=60"]).then((r) => r.slice(0, 8).map((x) => x.titulo), () => []);
      const v = await decide(model, { criterios: rule.criterios, conTasks: rule.conTasks, persona: nameOf(from), titulos, mensajes });
      if (!v.pide_hu) return finish("nada", { detail: [`${nameOf(from)} no pide una HU nueva: te espera en Mensajes.`] }, true);
      if (!v.cumple || !v.titulo.trim()) {
        const falta = v.falta.join("; ") || "completar los criterios";
        if (before.length >= MAX_ASKS) return finish("fallida", { detail: [`Después de ${before.length} intentos, a la solicitud de ${nameOf(from)} todavía le falta: ${falta}.`] });
        await people.sendAuto(leader, from, v.pregunta.trim() || `Para crear la HU falta: ${falta}.`);
        return finish("hecha", { detail: [`A la solicitud de ${nameOf(from)} le falta: ${falta}. Linky ya se lo preguntó.`] }, true);
      }
      if (!from.email) return finish("fallida", { detail: [`${nameOf(from)} no tiene correo en Linky: no se puede asignar la HU.`] });
      const tasks = rule.conTasks ? v.tasks.slice(0, 20).map((t) => ({ titulo: t.titulo, ...(t.descripcion.trim() ? { descripcion: t.descripcion } : {}), ...(t.horas ? { estimado: t.horas } : {}) })) : [];
      const { plan, blocked } = await azure.preview(leader, [
        { accion: "crear_hu", titulo: v.titulo.trim().slice(0, 250), descripcion: v.descripcion, persona: from.email, sprint: rule.sprint, ...(rule.etiquetas.length ? { etiquetas: rule.etiquetas } : {}), ...(tasks.length ? { tasks } : {}) },
      ]);
      if (!plan) {
        await people.sendAuto(leader, from, "Tu solicitud ya tiene todo. La HU la termina de crear tu líder.");
        return finish("fallida", { detail: [`La solicitud de ${nameOf(from)} cumple, pero la HU no se pudo preparar: ${blocked.join(" ")}`] });
      }
      const twin = plan.avisos.find((x) => /^Ya existe/.test(x));
      if (rule.modo === "preparar" || twin) {
        await people.sendAuto(leader, from, "Tu solicitud ya tiene todo. La HU quedó lista y espera la aprobación de tu líder.");
        return finish("espera", { detail: [...plan.lines, ...plan.avisos], file: plan.file, snapshot: plan.snapshot, why: twin ?? `${nameOf(from)} pidió una HU y cumple tus criterios.` });
      }
      const r = await azure.apply(leader, plan.file, plan.snapshot);
      await close(leader, from, request.id, r);
      return finish(r.resultados.every((x) => x.ok) ? "hecha" : "fallida", { detail: outcomeOf(r) });
    } catch (e) {
      if (!isExpected(e)) deps.log?.warn({ err: (e as Error).message }, "no se pudo revisar una solicitud");
      return finish("fallida", { detail: [`No se pudo revisar la solicitud de ${nameOf(from)}: ${isExpected(e) ? (e as Error).message : "la inteligencia artificial no respondió"}. Te espera en Mensajes.`] });
    }
  }

  /** Con la HU en Azure: la solicitud queda hecha y la persona recibe el número. */
  async function close(leader: UserRow, from: UserRow, requestId: string, r: AzureApplied): Promise<void> {
    const hu = r.resultados[0];
    if (!hu?.ok || !hu.id) return;
    const more = r.resultados.slice(1).filter((x) => x.ok).length;
    await people.requests.settle(leader, requestId, "hecha", `HU #${hu.id} creada.`, true).catch((e: unknown) => {
      if (!isExpected(e)) throw e; // ya estaba resuelta
    });
    await people.sendAuto(leader, from, `Listo: tu HU es la #${hu.id}${more ? `, con ${more} Task${more === 1 ? "" : "s"}` : ""}.`, [hu.id]);
  }

  // Una solicitud a la vez por líder: la respuesta de la persona no se cruza con la revisión anterior.
  const queue = new Map<string, Promise<unknown>>();
  const inOrder = (leaderId: string, fn: () => Promise<void>) => {
    const next = (queue.get(leaderId) ?? Promise.resolve())
      .then(() => (deps.stopped() ? undefined : fn()))
      .catch((e: unknown) => deps.log?.warn({ err: (e as Error).message }, "no se pudo atender una solicitud"));
    queue.set(leaderId, next);
    void deps.track(next);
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
