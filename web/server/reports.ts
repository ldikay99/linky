/**
 * Informe de horas del sprint (solo lectura). Cada persona ve el suyo; scrum y líder (modo multi) el de las personas
 * que el admin puso a su cargo, y nadie más; el admin (y la dueña del equipo) el de todas las personas activas del área
 * y lo exporta a CSV. Las personas se leen con su propio espacio y sus propias credenciales: aquí no pasa ningún token,
 * y nada se escribe en Azure ni en Ripor.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { MSG } from "../shared/messages.js";
import { areaCan, type Tenancy } from "../shared/roles.js";
import { Schemas } from "../shared/schemas.js";
import { bad, parse } from "./http.js";
import { teamOf } from "./linky/access.js";
import { hoursCsv } from "./linky/hoursCsv.js";
import type { HoursReports } from "./linky/hoursReport.js";
import type { createWorkspaces } from "./linky/workspace.js";
import type { Store } from "./store/db.js";

/** Cada lectura del área corre el CLI de varias personas: pocas por minuto. */
const ADMIN = { config: { role: "admin" as const, rateLimit: { max: 10, timeWindow: "1 minute" } } };
const SELF = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };
/** El del equipo corre el CLI de varias personas, como el del área. */
const ADMIN_RATE = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

/** Nombre de archivo seguro (solo ASCII) a partir del sprint. */
const slug = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "area";

export function registerReportRoutes(app: FastifyInstance, deps: { store: Store; workspaces: ReturnType<typeof createWorkspaces>; hours: HoursReports; tenancy: Tenancy }) {
  const { store, workspaces, hours, tenancy } = deps;
  const team = async (req: FastifyRequest, query: { sprint?: string; force?: "1" }, what: string) => {
    const t = await hours.team(await store.listUsers(), (u) => workspaces.forUser(u), { sprint: query.sprint, force: query.force === "1" });
    await store.audit(req.user!.id, `admin.report.hours.${what}`, `${t.people.length} personas${query.sprint ? `, sprint ${query.sprint}` : ""}`);
    return t;
  };

  // Mi informe: solo el de la persona de la sesión.
  app.get("/api/reports/hours", SELF, async (req, reply) => {
    const q = parse(Schemas.hoursQuery, req.query, reply);
    if (!q) return;
    return hours.person(req.user!, workspaces.forUser(req.user!), { sprint: q.sprint, force: q.force === "1", withTasks: true });
  });

  // Mi equipo (scrum y líder, modo multi): solo las personas activas a su cargo. A cualquier otro rol, 403.
  app.get("/api/team/reports/hours", ADMIN_RATE, async (req, reply) => {
    const me = req.user!;
    if (tenancy !== "multi" || !areaCan(me.areaRole).teamView) {
      await store.audit(me.id, "auth.forbidden", "/api/team/reports/hours");
      return bad(reply, MSG.forbidden, 403, { code: "forbidden" });
    }
    const q = parse(Schemas.hoursQuery, req.query, reply);
    if (!q) return;
    const t = await hours.team(await teamOf(store, me), (u) => workspaces.forUser(u), { sprint: q.sprint, force: q.force === "1" });
    await store.audit(me.id, "team.report.hours.view", `${t.people.length} personas${q.sprint ? `, sprint ${q.sprint}` : ""}`);
    return t;
  });

  // El área: una fila por persona activa (solo admin).
  app.get("/api/admin/reports/hours", ADMIN, async (req, reply) => {
    const q = parse(Schemas.hoursQuery, req.query, reply);
    if (!q) return;
    return team(req, q, "view");
  });

  app.get("/api/admin/reports/hours.csv", ADMIN, async (req, reply) => {
    const q = parse(Schemas.hoursQuery, req.query, reply);
    if (!q) return;
    const t = await team(req, q, "export");
    return reply
      .header("Content-Type", "text/csv; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="horas-${slug(t.sprintLabel)}.csv"`)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .send(hoursCsv(t));
  });
}
