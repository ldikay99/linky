/**
 * Rutas de los recordatorios del registro diario: ver los propios, elegir si activarlos y a qué hora, y revisar ahora.
 * Cada persona solo ve lo suyo. El resumen para quien administra el área vive en /api/admin/reminders (security/admin.ts).
 */
import type { FastifyInstance } from "fastify";
import { MSG } from "../../shared/messages.js";
import { Schemas } from "../../shared/schemas.js";
import { bad, parse } from "../http.js";
import type { Store } from "../store/db.js";
import type { Reminders } from "./reminders.js";

const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

export function registerReminderRoutes(app: FastifyInstance, { store, reminders }: { store: Store; reminders: Reminders }) {
  app.get("/api/reminders", perMinute(60), async (req) => reminders.view(req.user!));

  app.patch("/api/reminders/settings", perMinute(20), async (req, reply) => {
    const body = parse(Schemas.reminderSettings, req.body, reply);
    if (!body) return;
    const u = req.user!;
    const prefs = await store.reminderPrefs(u.id);
    await store.setReminderPrefs(u.id, body);
    // Apagados, no queda ninguno a la vista; al volver a activarlos se revisa de nuevo.
    if (body.enabled === false && prefs.enabled) await store.clearReminders(u.id);
    await store.audit(u.id, "reminders.settings", [body.enabled === undefined ? null : body.enabled ? "activados" : "apagados", body.hour ? `hora ${body.hour}` : null].filter(Boolean).join(", "));
    // Con una hora que ya pasó, el aviso de hoy sale de una vez en lugar de esperar la siguiente pasada.
    if (body.hour && body.hour !== prefs.hour) void reminders.due(u).then((d) => d && reminders.check(u)).catch(() => undefined);
    return reminders.view(u);
  });

  // Revisa ahora (p. ej. tras registrar el día): lee Ripor y Azure con los conectores de la persona. Solo lectura.
  app.post("/api/reminders/check", perMinute(6), async (req, reply) => {
    const u = req.user!;
    if (!(await reminders.check(u))) return bad(reply, MSG.reminderBusy, 409);
    return reminders.view(u);
  });
}
