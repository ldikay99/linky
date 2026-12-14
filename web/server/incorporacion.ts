/**
 * Incorporación de las personas del área (solo admin): por persona, qué herramientas tiene conectadas, si ya hizo su
 * primer registro, si recibe recordatorios y cuál es el siguiente paso. Solo estados: ni tokens, ni sesiones, ni el
 * contenido de sus registros. Las herramientas se leen con el diagnóstico de cada persona (su espacio y sus
 * credenciales), el mismo de sus conectores, que se guarda unos minutos.
 */
import type { FastifyInstance } from "fastify";
import type { AdminIncorporation, ConnectorsResponse, IncorporationReport, IncorporationTool } from "../shared/protocol.js";
import type { Connectors } from "./linky/connectors.js";
import type { createWorkspaces } from "./linky/workspace.js";
import type { Store, UserRow } from "./store/db.js";

const ADMIN = { config: { role: "admin" as const, rateLimit: { max: 10, timeWindow: "1 minute" } } };
const PARALLEL = 3;
/** Auditoría de una escritura aprobada: la persona ya registró algo con Linky. */
const WRITE_APPROVED = "approval.approved";

export type Tools = AdminIncorporation["tools"];

/** Las herramientas de una persona, o null si no se pudieron leer. */
export type ToolsSource = (user: UserRow, force: boolean) => Promise<Tools | null>;

const unknownTools: Tools = { azure: "unknown", google: "unknown", ripor: "unknown", chat: "unknown" };

/** Solo los cuatro estados conocidos: lo que la fuente traiga de más no sale de aquí. */
const only = (v: unknown): IncorporationTool => (v === "connected" || v === "missing" ? v : "unknown");
const clean = (t: Tools): Tools => ({ azure: only(t.azure), google: only(t.google), ripor: only(t.ripor), chat: only(t.chat) });

/** Estado de las herramientas a partir del diagnóstico de conectores. Azure cuenta con su configuración inicial hecha. */
export function toolsFrom(r: ConnectorsResponse): Tools | null {
  if (r.unreadable) return null;
  const find = (id: string) => r.connectors.find((c) => c.id === id);
  const state = (id: string, extra = true): IncorporationTool => (find(id)?.state === "connected" && extra ? "connected" : "missing");
  return { azure: state("azure", find("azure")?.profileDone !== false), google: state("google"), ripor: state("ripor"), chat: state("chat") };
}

export type Progress = { activated: boolean; tools: Tools; firstRegistration: boolean; reminders: boolean };

/** Lo que falta, en el orden en que se incorpora una persona; null cuando ya terminó. Chat es opcional y no cuenta. */
export function nextStep(p: Progress): string | null {
  if (!p.activated) return "Entrar con la contraseña inicial y cambiarla por la suya.";
  const t = p.tools;
  if ([t.azure, t.google, t.ripor].includes("unknown")) return "No se pudo leer sus herramientas; revisa de nuevo más tarde.";
  if (t.azure !== "connected") return "Conectar Azure DevOps y completar su configuración inicial.";
  if (t.google !== "connected") return "Conectar su cuenta de Google.";
  if (t.ripor !== "connected") return "Conectar Ripor y elegir su proyecto de área.";
  if (!p.firstRegistration) return "Registrar su primer día.";
  if (!p.reminders) return "Activar los recordatorios del registro diario.";
  return null;
}

export function createIncorporation(source: ToolsSource) {
  async function person(store: Store, u: UserRow, registered: Set<string>, force: boolean): Promise<AdminIncorporation> {
    const prefs = await store.reminderPrefs(u.id);
    // Activada: ya entró y cambió la contraseña inicial que le dio el admin.
    const activated = Boolean(await store.passwordHash(u.id)) && !u.mustChangePassword;
    const read = activated ? await source(u, force).catch(() => null) : null;
    const tools = read ? clean(read) : unknownTools;
    // Primer registro: aprobó alguna escritura o ya hay historial de su registro diario (revisión o días pendientes).
    const firstRegistration = registered.has(u.id) || prefs.lastRunDay !== null || (prefs.enabled && (await store.reminders(u.id)).length > 0);
    const step = nextStep({ activated, tools, firstRegistration, reminders: prefs.enabled });
    return { userId: u.id, name: u.name || u.email || "", email: u.email, activated, tools, firstRegistration, reminders: prefs.enabled, complete: step === null, nextStep: step };
  }

  /** Todas las personas activas, de a PARALLEL; primero las que aún no terminan. */
  async function report(store: Store, users: UserRow[], force: boolean): Promise<IncorporationReport> {
    const active = users.filter((u) => !u.disabledAt);
    const registered = await store.usersWithAudit([WRITE_APPROVED]);
    const people: AdminIncorporation[] = new Array(active.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL, active.length) }, async () => {
        while (next < active.length) {
          const i = next++;
          people[i] = await person(store, active[i], registered, force);
        }
      }),
    );
    people.sort((a, b) => Number(a.complete) - Number(b.complete) || a.name.localeCompare(b.name, "es"));
    const complete = people.filter((p) => p.complete).length;
    return { generatedAt: Date.now(), summary: { total: people.length, complete, inProgress: people.length - complete }, people };
  }

  return { report };
}

export type Incorporation = ReturnType<typeof createIncorporation>;

/** La fuente real: el diagnóstico de conectores de cada persona, con su espacio. */
export function connectorsSource(connectors: Connectors, workspaces: ReturnType<typeof createWorkspaces>): ToolsSource {
  return async (user, force) => toolsFrom(await connectors.status(user, workspaces.forUser(user), force));
}

export function registerIncorporationRoutes(app: FastifyInstance, deps: { store: Store; incorporation: Incorporation }) {
  const { store, incorporation } = deps;
  app.get<{ Querystring: { force?: string } }>("/api/admin/incorporacion", ADMIN, async (req) => {
    const r = await incorporation.report(store, await store.listUsers(), req.query.force === "1");
    await store.audit(req.user!.id, "admin.incorporacion.view", `${r.summary.total} personas`);
    return r;
  });
}
