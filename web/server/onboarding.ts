/**
 * Configuración inicial: lo que Linky deduce (Azure, último día de Ripor, reuniones de varias semanas) para que la
 * persona solo confirme, y sus respuestas a medias para retomarla en otro momento o en otro equipo. Deducir no guarda
 * nada en Azure ni en Ripor; el perfil se guarda cuando la persona ya confirmó.
 * Cada paso tiene su tiempo total (esperar a Google o a un puesto libre cuenta dentro de él, ver linky/workspace.ts) y siempre
 * responde antes que la interfaz se canse de esperar (ONBOARDING_WAIT_MS en client/src/api.ts).
 */
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { readJsonFileOr, writePrivateJson } from "../../agent/lib/storage/jsonFile.js";
import type { OnboardingDeduction, OnboardingDraft, RiporDeduction } from "../shared/protocol.js";
import { roleCan } from "../shared/roles.js";
import { Schemas } from "../shared/schemas.js";
import { bad, parse } from "./http.js";
import { cliError } from "./linky/cliError.js";
import type { Connectors } from "./linky/connectors.js";
import { cli, type createWorkspaces } from "./linky/workspace.js";
import type { Store } from "./store/db.js";

const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

type AzureJson = {
  azure: { organizacion: string; nombre: string; correo?: string; proyecto?: string; proyectos: Array<{ nombre: string; tusTasks: number }>; etiqueta?: string; etiquetas: Array<{ nombre: string; tusTasks: number }>; hus: Array<{ id: number; titulo: string; tusTasks: number }>; contexto?: string };
  perfil: null | {
    organizacion: string; proyecto: string; ocupacion?: string; contexto?: string; etiqueta?: string;
    lunesAJueves?: { start: string; end: string }; viernes?: { start: string; end: string }; almuerzo?: { start: string; end: string };
    creaHu?: string; cierraTask?: string; cierraHu?: string;
  };
};
type RiporJson = { fecha?: string; opciones: { proyectos: string[]; tareas: string[]; transportes: string[] }; chosen: { project?: string; task?: string; transport?: string } };

export function registerOnboardingRoutes(app: FastifyInstance, deps: { store: Store; workspaces: ReturnType<typeof createWorkspaces>; connectors: Connectors }) {
  const { store, workspaces, connectors } = deps;
  const ws = (req: FastifyRequest) => workspaces.forUser(req.user!);
  const draftFile = (req: FastifyRequest) => path.join(ws(req).linkyDir, "onboarding-web.json");

  /** Respuestas a medias. Un archivo dañado o de otra versión se ignora: se vuelve a preguntar. */
  app.get("/api/onboarding/draft", perMinute(60), async (req): Promise<OnboardingDraft> => {
    const r = Schemas.onboardingDraft.safeParse(await readJsonFileOr<unknown>(draftFile(req), {}).catch(() => ({})));
    return r.success ? r.data : {};
  });

  app.put("/api/onboarding/draft", perMinute(120), async (req, reply) => {
    const body = parse(Schemas.onboardingDraft, req.body, reply);
    if (!body) return;
    await writePrivateJson(draftFile(req), body);
    return { ok: true };
  });

  app.get("/api/onboarding/deduced", perMinute(20), async (req, reply) => {
    const u = req.user!;
    const r = await cli(ws(req), ["onboarding", "--deduce"], { timeoutMs: 90_000 });
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    const { azure: a, perfil: p } = r.json as AzureJson;
    // Si el admin ya le puso un líder, su etiqueta es la de ese líder: no se adivina.
    const leader = u.leaderId ? await store.userById(u.leaderId) : null;
    const tag = leader?.teamTag ?? a.etiqueta;
    const same = p && p.organizacion.toLowerCase() === a.organizacion.toLowerCase() ? p : null;
    const value: OnboardingDeduction = {
      organizationUrl: a.organizacion,
      name: a.nombre,
      ...(a.correo ? { email: a.correo } : {}),
      ...(a.proyecto ? { project: a.proyecto } : {}),
      projects: a.proyectos.map((x) => ({ name: x.nombre, tasks: x.tusTasks })),
      ...(tag ? { tag } : {}),
      tags: a.etiquetas.map((x) => ({ name: x.nombre, tasks: x.tusTasks })),
      hus: a.hus.map((h) => ({ id: h.id, title: h.titulo, tasks: h.tusTasks })),
      ...(a.contexto ? { context: a.contexto } : {}),
      ...(same
        ? {
            profile: {
              project: same.proyecto, tag: same.etiqueta ?? "", occupation: same.ocupacion ?? "", context: same.contexto ?? "",
              ...(same.lunesAJueves && same.viernes && same.almuerzo ? { schedule: { mondayToThursday: same.lunesAJueves, friday: same.viernes, lunchStart: same.almuerzo.start, lunchEnd: same.almuerzo.end } } : {}),
              leads: same.creaHu === "user_or_ai_with_approval",
            },
          }
        : {}),
    };
    return value;
  });

  app.get("/api/onboarding/ripor", perMinute(10), async (req, reply) => {
    const r = await cli(ws(req), ["ripor", "catalog", "--recent"], { timeoutMs: 120_000 });
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    const j = r.json as RiporJson;
    const value: RiporDeduction = {
      ...(j.fecha ? { date: j.fecha } : {}),
      project: j.chosen.project ?? "",
      task: j.chosen.task ?? "",
      transport: j.chosen.transport ?? "",
      projects: j.opciones.proyectos,
      tasks: j.opciones.tareas,
      transports: j.opciones.transportes,
    };
    return value;
  });

  app.post("/api/onboarding/ripor", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.riporSetup, req.body, reply);
    if (!body) return;
    const w = ws(req);
    const r = await cli(w, ["ripor", "setup", "--answers", path.join(w.linkyDir, "ripor-setup-answers.json"), `--project=${body.project}`, `--task=${body.task}`, `--transporte=${body.transport}`], { timeoutMs: 60_000 });
    connectors.invalidate(req.user!, "ripor");
    await store.audit(req.user!.id, "onboarding.ripor", r.ok ? "ok" : "error");
    return r.ok ? { ok: true } : bad(reply, cliError(r.text), 422);
  });

  app.get("/api/onboarding/meetings", perMinute(10), async (req, reply) => {
    const q = parse(Schemas.meetingsQuery, req.query, reply);
    if (!q) return;
    return connectors.meetings(ws(req), q);
  });

  app.post("/api/onboarding/meetings", perMinute(120), async (req, reply) => {
    const body = parse(Schemas.meeting, req.body, reply);
    if (!body) return;
    const r = await connectors.classifyMeeting(ws(req), body.title, body.action);
    return r.ok ? { ok: true } : bad(reply, cliError(r.text), 422);
  });

  app.post("/api/onboarding/profile", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.profile, req.body, reply);
    if (!body) return;
    // Quién crea HU y quién cierra sale del rol que asignó el admin, no del formulario; owner lo elige en el suyo.
    const { role } = req.user!;
    if (role !== "owner") {
      const can = roleCan(role);
      body.huCreation = can.createHu ? "user_or_ai_with_approval" : "leader_or_third_party_only";
      body.taskClose = body.huClose = can.close ? "same_user" : "leader_or_third_party";
    }
    const r = await connectors.saveProfile(req.user!, ws(req), body);
    await store.audit(req.user!.id, "onboarding.profile", r.ok ? "ok" : "error");
    return r.ok ? { ok: true } : bad(reply, cliError(r.text), 422);
  });
}
