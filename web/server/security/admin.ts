/**
 * Gestión de personas (solo admin, ver docs/ROLES-Y-PERMISOS.md): crear cuentas con enlace de activación, asignar rol,
 * desactivar y reactivar, desbloquear, dar un enlace para fijar una contraseña nueva y consultar la auditoría
 * (acciones y accesos a secretos: quién, qué secreto por nombre, acción y resultado; nunca el valor).
 * El admin no ve contraseñas, conversaciones, memoria, adjuntos ni tokens de nadie: nada de eso pasa por aquí.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { MSG } from "../../shared/messages.js";
import type { AdminReminder, AdminUser, AuditEntry, SecretAccessEntry } from "../../shared/protocol.js";
import { Schemas } from "../../shared/schemas.js";
import type { Config } from "../config.js";
import { bad, parse } from "../http.js";
import type { Store, UserRow } from "../store/db.js";
import { accountKey, issueLink } from "./accounts.js";

const ADMIN = { config: { role: "admin" as const } };

export function registerAdminRoutes(app: FastifyInstance, { config, store }: { config: Config; store: Store }) {

  async function view(u: UserRow): Promise<AdminUser> {
    const t = u.email ? await store.throttle(accountKey(u.email)) : null;
    const lockedUntil = t?.lockedUntil && t.lockedUntil > Date.now() ? t.lockedUntil : null;
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      disabled: Boolean(u.disabledAt),
      hasPassword: Boolean(await store.passwordHash(u.id)),
      lockedUntil,
      failures: t?.failures ?? 0,
      createdAt: u.createdAt,
    };
  }

  /** La persona sobre la que actúa el admin; ni su propia cuenta ni la dueña del equipo cambian de rol o estado aquí. */
  async function target(id: string, reply: FastifyReply, adminId: string, guard: boolean): Promise<UserRow | null> {
    const parsed = Schemas.id.safeParse(id);
    const u = parsed.success ? await store.userById(parsed.data) : null;
    if (!u) {
      void bad(reply, MSG.userNotFound, 404);
      return null;
    }
    if (guard && u.role === "owner") {
      void bad(reply, MSG.ownerChange, 409);
      return null;
    }
    if (guard && u.id === adminId) {
      void bad(reply, MSG.selfChange, 409);
      return null;
    }
    return u;
  }

  app.get("/api/admin/users", ADMIN, async () => Promise.all((await store.listUsers()).map(view)));

  app.post("/api/admin/users", { ...ADMIN, config: { ...ADMIN.config, rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = parse(Schemas.newUser, req.body, reply);
    if (!body) return;
    if (await store.userByEmail(body.email)) return bad(reply, MSG.emailTaken, 409);
    const u = await store.createUser(body.name, body.email, body.role);
    const link = await issueLink(config, store, u.id);
    await store.audit(req.user!.id, "admin.user.created", `persona ${u.id}, rol ${u.role}`);
    return { user: await view(u), ...link };
  });

  app.patch<{ Params: { id: string } }>("/api/admin/users/:id", ADMIN, async (req, reply) => {
    const body = parse(Schemas.patchUser, req.body, reply);
    if (!body) return;
    const u = await target(req.params.id, reply, req.user!.id, true);
    if (!u) return;
    const changes: string[] = [];
    if (body.role && body.role !== u.role) {
      await store.updateUser(u.id, { role: body.role });
      changes.push(`rol ${body.role}`);
    }
    if (body.disabled !== undefined && body.disabled !== Boolean(u.disabledAt)) {
      await store.updateUser(u.id, { disabledAt: body.disabled ? Date.now() : null });
      if (body.disabled) {
        // Desactivar: no inicia sesión, se cierran sus sesiones y sus enlaces dejan de servir.
        const n = await store.deleteSessions(u.id);
        await store.deleteInvites(u.id);
        changes.push(`desactivada, ${n} sesiones cerradas`);
      } else changes.push("reactivada");
    }
    if (changes.length) await store.audit(req.user!.id, "admin.user.updated", `persona ${u.id}: ${changes.join("; ")}`);
    return view((await store.userById(u.id))!);
  });

  app.post<{ Params: { id: string } }>("/api/admin/users/:id/unlock", ADMIN, async (req, reply) => {
    const u = await target(req.params.id, reply, req.user!.id, false);
    if (!u) return;
    if (u.email) await store.clearThrottle(accountKey(u.email));
    await store.audit(req.user!.id, "admin.user.unlocked", `persona ${u.id}`);
    return view(u);
  });

  app.post<{ Params: { id: string } }>("/api/admin/users/:id/link", { ...ADMIN, config: { ...ADMIN.config, rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const u = await target(req.params.id, reply, req.user!.id, false);
    if (!u) return;
    if (u.disabledAt) return bad(reply, MSG.userDisabled, 409);
    if (!u.email) return bad(reply, MSG.emailInvalid, 409);
    const link = await issueLink(config, store, u.id);
    await store.clearThrottle(accountKey(u.email));
    await store.audit(req.user!.id, "admin.user.link", `persona ${u.id}`);
    return { user: await view(u), ...link };
  });

  // Quién tiene días pendientes: solo conteo y fechas (nunca el contenido de sus registros). Las cuentas desactivadas no cuentan.
  app.get("/api/admin/reminders", ADMIN, async (): Promise<AdminReminder[]> => {
    const out: AdminReminder[] = [];
    for (const u of await store.listUsers()) {
      if (u.disabledAt) continue;
      const prefs = await store.reminderPrefs(u.id);
      const days = prefs.enabled ? (await store.reminders(u.id)).map((r) => r.day) : [];
      out.push({ userId: u.id, name: u.name || u.email || "", enabled: prefs.enabled, count: days.length, days, checkedAt: prefs.lastCheckedAt });
    }
    return out.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  });

  const names = async () => new Map((await store.listUsers()).map((u) => [u.id, u.name || u.email || ""]));

  app.get("/api/admin/audit", ADMIN, async (): Promise<AuditEntry[]> => {
    const who = await names();
    return (await store.auditEntries(200)).map((a) => ({ ...a, who: a.userId ? (who.get(a.userId) ?? null) : null }));
  });

  app.get("/api/admin/secret-access", ADMIN, async (): Promise<SecretAccessEntry[]> => {
    const who = await names();
    return (await store.secretAccessEntries(300)).map((a) => ({ ...a, who: a.userId ? (who.get(a.userId) ?? null) : null }));
  });
}
