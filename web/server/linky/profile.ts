/**
 * Lo que Linky deduce de la persona (perfil de Azure, valores de Ripor) y lo que ella marca de su calendario, para verlo y
 * corregirlo en la tarjeta de cada conector. Nada de esto se pregunta: se arma solo al conectar (ver
 * agent/lib/profile/auto.ts) y aquí solo se cambia lo que la persona quiera.
 */
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { profileView } from "../../../agent/lib/profile/auto.js";
import type { AzureProfile, RiporDefaults } from "../../shared/protocol.js";
import { Schemas } from "../../shared/schemas.js";
import { bad, parse } from "../http.js";
import type { Store } from "../store/db.js";
import { cliError } from "./cliError.js";
import type { Connectors } from "./connectors.js";
import { cli, type createWorkspaces } from "./workspace.js";

const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

type Counted = Array<{ nombre: string; tusTasks: number }>;
type ProfileJson = { perfil: ReturnType<typeof profileView>; opciones?: { proyectos: Counted; etiquetas: Counted }; aviso?: string };
type RiporJson = { fecha?: string; opciones: { proyectos: string[]; tareas: string[]; transportes: string[] }; chosen: { project?: string; task?: string; transport?: string }; actual?: { project?: string; task?: string; transport?: string } };

const counted = (l: Counted = []) => l.map((x) => ({ name: x.nombre, tasks: x.tusTasks }));

function view({ perfil: p, opciones, aviso }: ProfileJson): AzureProfile {
  return {
    organizationUrl: p.organizacion ?? "",
    project: p.proyecto ?? "",
    tag: p.etiqueta ?? "",
    occupation: p.ocupacion ?? "",
    context: p.contexto ?? "",
    schedule: { mondayToThursday: p.horario.lunesAJueves, friday: p.horario.viernes, lunch: p.horario.almuerzo },
    projects: counted(opciones?.proyectos),
    tags: counted(opciones?.etiquetas),
    ...(aviso ? { notice: "Azure no respondió: se muestra lo guardado." } : {}),
  };
}

export function registerProfileRoutes(app: FastifyInstance, deps: { store: Store; workspaces: ReturnType<typeof createWorkspaces>; connectors: Connectors }) {
  const { store, workspaces, connectors } = deps;
  const ws = (req: FastifyRequest) => workspaces.forUser(req.user!);

  app.get("/api/connectors/azure/profile", perMinute(30), async (req, reply) => {
    const r = await cli(ws(req), ["profile", "--deduce"], { timeoutMs: 90_000 });
    return r.ok ? view(r.json as ProfileJson) : bad(reply, cliError(r.text), 422);
  });

  app.put("/api/connectors/azure/profile", perMinute(20), async (req, reply) => {
    const body = parse(Schemas.azureProfile, req.body, reply);
    if (!body) return;
    const { project, tag, occupation, context, schedule } = body;
    const patch = {
      ...(project !== undefined ? { proyecto: project } : {}),
      ...(tag !== undefined ? { etiqueta: tag } : {}),
      ...(occupation !== undefined ? { ocupacion: occupation } : {}),
      ...(context !== undefined ? { contexto: context } : {}),
      ...(schedule ? { horario: { lunesAJueves: schedule.mondayToThursday, viernes: schedule.friday, almuerzo: schedule.lunch } } : {}),
    };
    const r = await cli(ws(req), ["profile", `--set=${JSON.stringify(patch)}`], { timeoutMs: 60_000, quick: true });
    connectors.invalidate(req.user!, "azure");
    await store.audit(req.user!.id, "connector.azure.profile", r.ok ? "ok" : "error");
    return r.ok ? view(r.json as ProfileJson) : bad(reply, cliError(r.text), 422);
  });

  app.get("/api/connectors/ripor/setup", perMinute(10), async (req, reply) => {
    const r = await cli(ws(req), ["ripor", "catalog", "--recent"], { timeoutMs: 120_000 });
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    const j = r.json as RiporJson;
    const now = { ...j.chosen, ...j.actual };
    const value: RiporDefaults = {
      ...(j.fecha ? { date: j.fecha } : {}),
      project: now.project ?? "",
      task: now.task ?? "",
      transport: now.transport ?? "",
      projects: j.opciones.proyectos,
      tasks: j.opciones.tareas,
      transports: j.opciones.transportes,
    };
    return value;
  });

  app.post("/api/connectors/ripor/setup", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.riporSetup, req.body, reply);
    if (!body) return;
    const w = ws(req);
    const r = await cli(w, ["ripor", "setup", "--answers", path.join(w.linkyDir, "ripor-setup-answers.json"), `--project=${body.project}`, `--task=${body.task}`, `--transporte=${body.transport}`], { timeoutMs: 60_000 });
    connectors.invalidate(req.user!, "ripor");
    await store.audit(req.user!.id, "connector.ripor.setup", r.ok ? "ok" : "error");
    return r.ok ? { ok: true } : bad(reply, cliError(r.text), 422);
  });

  app.get("/api/connectors/google/meetings", perMinute(10), async (req, reply) => {
    const q = parse(Schemas.meetingsQuery, req.query, reply);
    if (!q) return;
    return connectors.meetings(ws(req), q);
  });

  app.post("/api/connectors/google/meetings", perMinute(120), async (req, reply) => {
    const body = parse(Schemas.meeting, req.body, reply);
    if (!body) return;
    const r = await connectors.classifyMeeting(ws(req), body.title, body.action);
    return r.ok ? { ok: true } : bad(reply, cliError(r.text), 422);
  });
}
