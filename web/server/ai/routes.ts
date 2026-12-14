/**
 * Proveedores de IA (solo admin): conectar y probar llaves, elegir qué usa cada tarea, ver el saldo y el consumo por
 * persona. Las llaves nunca vuelven a salir: el panel solo recibe su comienzo enmascarado.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AI_PROVIDERS, aiConnectSchema, aiSettingsSchema } from "../../shared/ai.js";
import { bad, parse } from "../http.js";
import type { Store } from "../store/db.js";
import type { AiHub } from "./hub.js";

const ADMIN = { config: { role: "admin" as const } };
/** Probar una llave llama al proveedor: pocas por minuto. */
const ADMIN_TEST = { config: { role: "admin" as const, rateLimit: { max: 10, timeWindow: "1 minute" } } };
const providerParam = z.enum(AI_PROVIDERS, { error: "Proveedor desconocido." });

export function registerAiRoutes(app: FastifyInstance, { store, hub }: { store: Store; hub: AiHub }) {
  app.get("/api/admin/ai", ADMIN, async () => hub.view());

  app.post<{ Params: { provider: string } }>("/api/admin/ai/providers/:provider", ADMIN_TEST, async (req, reply) => {
    const provider = parse(providerParam, req.params.provider, reply);
    if (!provider) return;
    const body = parse(aiConnectSchema, req.body, reply);
    if (!body) return;
    const r = await hub.connect(provider, body, req.user!.id);
    await store.audit(req.user!.id, "admin.ai.provider.saved", `${provider}: ${r.ok ? "ok" : "rechazado"}`);
    if (!r.ok) return bad(reply, r.message, 422);
    return { ok: true, message: r.message, view: await hub.view() };
  });

  app.post<{ Params: { provider: string } }>("/api/admin/ai/providers/:provider/test", ADMIN_TEST, async (req, reply) => {
    const provider = parse(providerParam, req.params.provider, reply);
    if (!provider) return;
    const r = await hub.retest(provider, req.user!.id);
    await store.audit(req.user!.id, "admin.ai.provider.tested", `${provider}: ${r.ok ? "ok" : "falló"}`);
    return { ok: r.ok, message: r.message, view: await hub.view() };
  });

  app.delete<{ Params: { provider: string } }>("/api/admin/ai/providers/:provider", ADMIN, async (req, reply) => {
    const provider = parse(providerParam, req.params.provider, reply);
    if (!provider) return;
    if (!(await hub.disconnect(provider))) return bad(reply, "Ese proveedor no está conectado.", 404);
    await store.audit(req.user!.id, "admin.ai.provider.removed", provider);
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
