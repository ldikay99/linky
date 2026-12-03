/**
 * Informe de horas del sprint (solo lectura). Cada persona ve el suyo; el admin (y la dueña del equipo) ve el de todas
 * las personas activas del área y lo exporta a CSV. Las personas se leen con su propio espacio y sus propias
 * credenciales: aquí no pasa ningún token, y nada se escribe en Azure ni en Ripor.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Schemas } from "../shared/schemas.js";
import { parse } from "./http.js";
import { hoursCsv } from "./linky/hoursCsv.js";
import type { HoursReports } from "./linky/hoursReport.js";
import type { createWorkspaces } from "./linky/workspace.js";
import type { Store } from "./store/db.js";

/** Cada lectura del área corre el CLI de varias personas: pocas por minuto. */
const ADMIN = { config: { role: "admin" as const, rateLimit: { max: 10, timeWindow: "1 minute" } } };
const SELF = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

/** Nombre de archivo seguro (solo ASCII) a partir del sprint. */
const slug = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "area";

export function registerReportRoutes(app: FastifyInstance, deps: { store: Store; workspaces: ReturnType<typeof createWorkspaces>; hours: HoursReports }) {
  const { store, workspaces, hours } = deps;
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
