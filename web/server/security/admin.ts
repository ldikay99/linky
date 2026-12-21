/**
 * Gestión de personas (solo admin, ver docs/ROLES-Y-PERMISOS.md): crear cuentas con usuario (correo) y contraseña
 * inicial, asignar el rol (admin, líder o usuario), la persona a cargo y la etiqueta de Azure de cada líder, desactivar y reactivar, desbloquear, poner una contraseña nueva y consultar la auditoría
 * (acciones y accesos a secretos: quién, qué secreto por nombre, acción y resultado; nunca el valor).
 * Sin enlaces de invitación. La contraseña que pone el admin solo sirve para entrar y cambiarla.
 * El admin no ve contraseñas, conversaciones, memoria, adjuntos ni tokens de nadie: nada de eso pasa por aquí.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { MSG } from "../../shared/messages.js";
import { passwordMessage, passwordProblem } from "../../shared/password.js";
import type { AdminReminder, AdminUser, AuditEntry, LoginAttemptEntry, SecretAccessEntry } from "../../shared/protocol.js";
import { leadsTeam, isAdmin } from "../../shared/roles.js";
import { Schemas } from "../../shared/schemas.js";
import { bad, parse } from "../http.js";
import { deducedTeamTag } from "../linky/access.js";
import { areaLeaderTags } from "../review.js";
import type { Store, UserPatch, UserRow } from "../store/db.js";
import { accountHash } from "./accounts.js";
import { PASSWORD_PARAMS, hashPassword, type Argon2Params } from "./password.js";

const ADMIN = { config: { role: "admin" as const } };
const LIMITED = { config: { role: "admin" as const, rateLimit: { max: 30, timeWindow: "1 minute" } } };

export function registerAdminRoutes(app: FastifyInstance, { store, passwordParams, onDisabled }: { store: Store; passwordParams?: Argon2Params; onDisabled?: (userId: string) => Promise<void> }) {
  const params = passwordParams ?? PASSWORD_PARAMS;

  /** Para ver si a un líder le falta su etiqueta: las personas y las etiquetas de líder del área (una vez por pedido). */
  const area = async () => {
    const [users, tags] = await Promise.all([store.listUsers(), areaLeaderTags(store).catch(() => [] as string[])]);
    return { users, tags };
  };
  async function view(u: UserRow, known?: { users: UserRow[]; tags: string[] }): Promise<AdminUser> {
    const t = u.email ? await store.accountThrottle(accountHash(u.email)) : null;
    const a = leadsTeam(u.role) && !u.teamTag ? (known ?? (await area())) : null;
    const lockedUntil = t?.lockedUntil && t.lockedUntil > Date.now() ? t.lockedUntil : null;
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      leaderId: u.leaderId,
      teamTag: u.teamTag,
      teamTagDeducida: a ? deducedTeamTag(u, a.users, a.tags) : null,
      azureAccount: u.azureAccount,
      huProjects: (u.huProjects ?? []).map(({ org, proyecto, estado, at }) => ({ org, proyecto, estado, at })),
      mustChangePassword: u.mustChangePassword,
      disabled: Boolean(u.disabledAt),
      hasPassword: Boolean(await store.passwordHash(u.id)),
      lockedUntil,
      failures: t?.failures ?? 0,
      createdAt: u.createdAt,
    };
  }

  /** La persona sobre la que actúa el admin; ni su propia cuenta ni owner cambian de rol o estado aquí. */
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

  /** La persona a cargo existe, está activa, es líder o admin y no es la misma persona. */
  async function leaderOk(leaderId: string | null | undefined, selfId: string | null): Promise<boolean> {
    if (!leaderId) return true;
    if (leaderId === selfId) return false;
    const l = await store.userById(leaderId);
    return Boolean(l && !l.disabledAt && leadsTeam(l.role));
  }

  /** Contraseña que pone el admin: la política completa; la persona la cambia al entrar. */
  async function setInitialPassword(u: Pick<UserRow, "id" | "email" | "name" | "role">, password: string, reply: FastifyReply): Promise<boolean> {
    const problem = passwordProblem(password, u);
    if (problem) {
      void bad(reply, passwordMessage(problem, u.role));
      return false;
    }
    await store.setPassword(u.id, await hashPassword(password, params));
    await store.updateUser(u.id, { mustChangePassword: true });
    return true;
  }

  app.get("/api/admin/users", ADMIN, async () => {
    const known = await area();
    return Promise.all(known.users.map((u) => view(u, known)));
  });

  app.post("/api/admin/users", LIMITED, async (req, reply) => {
    const body = parse(Schemas.newUser, req.body, reply);
    if (!body) return;
    if (await store.userByEmail(body.email)) return bad(reply, MSG.emailTaken, 409);
    if (!(await leaderOk(body.leaderId, null))) return bad(reply, MSG.leaderInvalid);
    const problem = passwordProblem(body.password, body);
    if (problem) return bad(reply, passwordMessage(problem, body.role));
    const u = await store.createUser(body.name, body.email, body.role);
    await store.updateUser(u.id, { leaderId: body.leaderId, teamTag: leadsTeam(body.role) ? body.teamTag : null });
    if (!(await setInitialPassword(u, body.password, reply))) return;
    await store.audit(req.user!.id, "admin.user.created", `persona ${u.id}, rol ${u.role}`);
    return view((await store.userById(u.id))!);
  });

  app.patch<{ Params: { id: string } }>("/api/admin/users/:id", ADMIN, async (req, reply) => {
    const body = parse(Schemas.patchUser, req.body, reply);
    if (!body) return;
    // Rol y estado: ni la propia cuenta ni owner. La persona a cargo y la etiqueta sí.
    const guarded = body.role !== undefined || body.disabled !== undefined;
    const u = await target(req.params.id, reply, req.user!.id, guarded);
    if (!u) return;
    if (body.leaderId !== undefined && !(await leaderOk(body.leaderId, u.id))) return bad(reply, MSG.leaderInvalid);
    const changes: string[] = [];
    if (body.email !== undefined && body.email !== u.email) {
      const taken = await store.userByEmail(body.email);
      if (taken && taken.id !== u.id) return bad(reply, MSG.emailTaken, 409);
    }
    const who: UserPatch = {};
    if (body.name !== undefined && body.name !== u.name) {
      who.name = body.name;
      changes.push("nombre");
    }
    if (body.email !== undefined && body.email !== u.email) {
      who.email = body.email;
      changes.push("correo");
    }
    if (Object.keys(who).length) await store.updateUser(u.id, who);
    if (body.role && body.role !== u.role) {
      // Pasa a administrar: la clave que tenía pudo ser más corta, así que pone una nueva al entrar.
      const promoted = isAdmin({ role: body.role }) && !isAdmin(u);
      await store.updateUser(u.id, { role: body.role, ...(promoted ? { mustChangePassword: true } : {}) });
      changes.push(`rol ${body.role}`);
    }
    const team: UserPatch = {};
    // Un usuario no tiene etiqueta de equipo ni personas a su cargo.
    const role = body.role ?? u.role;
    if (!leadsTeam(role) && leadsTeam(u.role)) {
      const mine = (await store.listUsers()).filter((x) => x.leaderId === u.id);
      for (const x of mine) await store.updateUser(x.id, { leaderId: null });
      if (mine.length) changes.push(`${mine.length} personas quedan sin líder`);
    }
    const tag = leadsTeam(role) ? (body.teamTag !== undefined ? body.teamTag : u.teamTag) : null;
    if (tag !== u.teamTag) {
      team.teamTag = tag;
      changes.push(tag ? "etiqueta de equipo" : "sin etiqueta de equipo");
    }
    if (body.leaderId !== undefined && body.leaderId !== u.leaderId) {
      team.leaderId = body.leaderId;
      changes.push(body.leaderId ? `a cargo de ${body.leaderId}` : "sin persona a cargo");
    }
    if (body.azureAccount !== undefined && body.azureAccount !== u.azureAccount) {
      team.azureAccount = body.azureAccount;
      changes.push(body.azureAccount ? "cuenta en Azure" : "sin cuenta en Azure aparte");
    }
    if (Object.keys(team).length) await store.updateUser(u.id, team);
    if (body.disabled !== undefined && body.disabled !== Boolean(u.disabledAt)) {
      await store.updateUser(u.id, { disabledAt: body.disabled ? Date.now() : null });
      if (body.disabled) {
        // Desactivar: no inicia sesión, se cierran sus sesiones y se detienen sus chats en curso.
        const n = await store.deleteSessions(u.id);
        await onDisabled?.(u.id);
        changes.push(`desactivada, ${n} sesiones cerradas`);
      } else changes.push("reactivada");
    }
    if (changes.length) await store.audit(req.user!.id, "admin.user.updated", `persona ${u.id}: ${changes.join("; ")}`);
    return view((await store.userById(u.id))!);
  });

  app.post<{ Params: { id: string } }>("/api/admin/users/:id/unlock", ADMIN, async (req, reply) => {
    const u = await target(req.params.id, reply, req.user!.id, false);
    if (!u) return;
    if (u.email) await store.clearAccountThrottle(accountHash(u.email));
    await store.audit(req.user!.id, "admin.user.unlocked", `persona ${u.id}`);
    return view(u);
  });

  // Contraseña nueva (olvidó la suya): la persona entra con ella y debe cambiarla. Sus sesiones abiertas se cierran.
  app.post<{ Params: { id: string } }>("/api/admin/users/:id/password", LIMITED, async (req, reply) => {
    const body = parse(Schemas.resetPassword, req.body, reply);
    if (!body) return;
    const u = await target(req.params.id, reply, req.user!.id, false);
    if (!u) return;
    if (u.id === req.user!.id) return bad(reply, MSG.selfChange, 409);
    if (u.disabledAt) return bad(reply, MSG.userDisabled, 409);
    if (!u.email) return bad(reply, MSG.emailInvalid, 409);
    if (!(await setInitialPassword(u, body.password, reply))) return;
    const n = await store.deleteSessions(u.id);
    await store.forgetDevices(u.id);
    await store.clearAccountThrottle(accountHash(u.email));
    await store.audit(req.user!.id, "admin.user.password", `persona ${u.id}, ${n} sesiones cerradas`);
    return view((await store.userById(u.id))!);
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

  // Quién intentó entrar, desde dónde y cómo terminó. Nunca el correo que se escribió si no es de una cuenta.
  app.get("/api/admin/logins", ADMIN, async (): Promise<LoginAttemptEntry[]> => {
    const who = await names();
    return (await store.loginAttempts(300)).map((a) => ({ ...a, who: a.userId ? (who.get(a.userId) ?? null) : null }));
  });

  app.get("/api/admin/secret-access", ADMIN, async (): Promise<SecretAccessEntry[]> => {
    const who = await names();
    return (await store.secretAccessEntries(300)).map((a) => ({ ...a, who: a.userId ? (who.get(a.userId) ?? null) : null }));
  });
}
