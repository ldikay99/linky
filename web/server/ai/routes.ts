/**
 * Conexiones de IA (solo admin): agregar, editar, probar, hacer principal y quitar (varias por proveedor), elegir qué usa
 * cada tarea, ver el saldo y el consumo por persona. Las llaves nunca vuelven a salir: el panel solo recibe su comienzo enmascarado.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AI_MSG, aiAddSchema, aiConnectSchema, aiSettingsSchema } from "../../shared/ai.js";
import { bad, parse } from "../http.js";
import type { Store } from "../store/db.js";
import type { AiHub } from "./hub.js";

const ADMIN = { config: { role: "admin" as const } };
/** Probar una llave llama al proveedor: pocas por minuto. */
const ADMIN_TEST = { config: { role: "admin" as const, rateLimit: { max: 10, timeWindow: "1 minute" } } };
const idParam = z.string().regex(/^[a-z]+(-[0-9a-f]{8})?$/, { error: AI_MSG.noConnection });

export function registerAiRoutes(app: FastifyInstance, { store, hub }: { store: Store; hub: AiHub }) {
  app.get("/api/admin/ai", ADMIN, async () => hub.view());

  app.post("/api/admin/ai/connections", ADMIN_TEST, async (req, reply) => {
    const body = parse(aiAddSchema, req.body, reply);
    if (!body) return;
    const r = await hub.add(body, req.user!.id);
    await store.audit(req.user!.id, "admin.ai.connection.added", `${body.provider}${r.id ? ` ${r.id}` : ""}: ${r.ok ? "ok" : "rechazado"}`);
    if (!r.ok) return bad(reply, r.message, 422);
    return { ok: true, message: r.message, id: r.id, view: await hub.view() };
  });

  app.patch<{ Params: { id: string } }>("/api/admin/ai/connections/:id", ADMIN_TEST, async (req, reply) => {
    const id = parse(idParam, req.params.id, reply);
    if (!id) return;
    const body = parse(aiConnectSchema, req.body, reply);
    if (!body) return;
    const r = await hub.edit(id, body, req.user!.id);
    await store.audit(req.user!.id, "admin.ai.connection.saved", `${id}: ${r.ok ? "ok" : "rechazado"}`);
    if (!r.ok) return bad(reply, r.message, r.message === AI_MSG.noConnection ? 404 : 422);
    return { ok: true, message: r.message, view: await hub.view() };
  });

  app.post<{ Params: { id: string } }>("/api/admin/ai/connections/:id/test", ADMIN_TEST, async (req, reply) => {
    const id = parse(idParam, req.params.id, reply);
    if (!id) return;
    const r = await hub.retest(id, req.user!.id);
    if (r.message === AI_MSG.noConnection) return bad(reply, r.message, 404);
    await store.audit(req.user!.id, "admin.ai.connection.tested", `${id}: ${r.ok ? "ok" : "falló"}`);
    return { ok: r.ok, message: r.message, view: await hub.view() };
  });

  app.post<{ Params: { id: string } }>("/api/admin/ai/connections/:id/main", ADMIN, async (req, reply) => {
    const id = parse(idParam, req.params.id, reply);
    if (!id) return;
    const r = await hub.makeMain(id, req.user!.id);
    if (!r.ok) return bad(reply, r.message, 404);
    await store.audit(req.user!.id, "admin.ai.connection.main", id);
    return { ok: true, message: r.message, view: await hub.view() };
  });

  app.delete<{ Params: { id: string } }>("/api/admin/ai/connections/:id", ADMIN, async (req, reply) => {
    const id = parse(idParam, req.params.id, reply);
    if (!id) return;
    if (!(await hub.remove(id))) return bad(reply, AI_MSG.noConnection, 404);
    await store.audit(req.user!.id, "admin.ai.connection.removed", id);
    return { ok: true, view: await hub.view() };
  });

  app.patch("/api/admin/ai/settings", ADMIN, async (req, reply) => {
    const body = parse(aiSettingsSchema, req.body, reply);
    if (!body) return;
    const r = await hub.saveSettings(body, req.user!.id);
    if (!r.ok) return bad(reply, r.message, 422);
    await store.audit(req.user!.id, "admin.ai.settings", `chat ${body.chat ?? "-"}, adjuntos ${body.vision}, memoria ${body.embed}, dictado ${body.dictation}, respaldo ${body.fallback ? "sí" : "no"}`);
    return { ok: true, message: r.message, view: await hub.view() };
  });

  app.get("/api/admin/ai/balance", { config: { role: "admin" as const, rateLimit: { max: 20, timeWindow: "1 minute" } } }, async () => hub.balances());

  app.get<{ Querystring: { days?: string } }>("/api/admin/ai/usage", ADMIN, async (req) => {
    const days = Math.max(1, Math.min(366, Math.floor(Number(req.query.days ?? 30)) || 30));
    return hub.usage(days);
  });
}
