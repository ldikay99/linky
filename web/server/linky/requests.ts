/**
 * Solicitudes de una persona a su líder: crear una HU, cerrar una actividad o lo que su rol no hace. Le llegan a quien la
 * tiene a cargo; si no tiene a nadie, a un admin. Aquí solo viaja el texto: el cambio en Azure lo hace el líder con su
 * propia credencial. Modo multi: en single no hay a quién pedirle.
 */
import type { LeaderRequest, LeaderRequests } from "../../shared/protocol.js";
import { asksLeader, isAdmin, type Tenancy } from "../../shared/roles.js";
import { expected } from "../errors.js";
import type { RequestRow, RequestStatus, Store, UserRow } from "../store/db.js";

export type Requests = ReturnType<typeof createRequests>;

/** Quien avisa a las dos personas (ver work/people.ts). `auto`: la resolvió una automatización, que ya escribió lo suyo. */
export type RequestHooks = { sent?: (from: UserRow, to: UserRow, row: RequestRow) => Promise<void>; settled?: (by: UserRow, other: UserRow, row: RequestRow, auto: boolean) => Promise<void> };

export function createRequests(store: Store, tenancy: Tenancy, hooks: RequestHooks = {}) {
  /** A quién le llega: su líder activo o, sin uno, el primer admin activo. */
  async function leaderOf(u: UserRow): Promise<UserRow | null> {
    if (tenancy !== "multi" || !asksLeader(u.role)) return null;
    const own = u.leaderId ? await store.userById(u.leaderId) : null;
    if (own && !own.disabledAt && own.id !== u.id) return own;
    return (await store.listUsers()).find((x) => isAdmin(x) && !x.disabledAt && x.id !== u.id) ?? null;
  }

  async function list(u: UserRow): Promise<LeaderRequests> {
    const [received, sent, leader] = await Promise.all([store.requests(u.id, "recibidas"), store.requests(u.id, "enviadas", 30), leaderOf(u)]);
    const people = new Map((received.length || sent.length ? await store.listUsers() : []).map((x) => [x.id, x]));
    const view = (r: RequestRow, other: string): LeaderRequest => ({
      id: r.id,
      persona: people.get(other)?.name || people.get(other)?.email || "Cuenta eliminada",
      correo: people.get(other)?.email ?? null,
      texto: r.text,
      items: r.items,
      estado: r.status,
      respuesta: r.reply,
      creada: r.createdAt,
      resuelta: r.resolvedAt,
    });
    return { recibidas: received.map((r) => view(r, r.fromUser)), enviadas: sent.map((r) => view(r, r.toUser)), lider: leader ? leader.name || leader.email : null };
  }

  return {
    list,
    leaderOf,
    async send(u: UserRow, text: string, items: number[]): Promise<{ id: string; lider: string }> {
      const leader = await leaderOf(u);
      if (!leader) throw expected("No hay un líder ni un admin a quien enviarle la solicitud: el admin asigna tu líder en Personas.", 409);
      const id = await store.addRequest({ fromUser: u.id, toUser: leader.id, text, items });
      await store.audit(u.id, "request.sent", `para ${leader.id}`);
      await hooks.sent?.(u, leader, { id, fromUser: u.id, toUser: leader.id, text, items, status: "pendiente", reply: null, createdAt: Date.now(), resolvedAt: null });
      return { id, lider: leader.name || leader.email || "" };
    },
    async settle(u: UserRow, id: string, status: Exclude<RequestStatus, "pendiente">, reply?: string, auto = false): Promise<void> {
      const row = hooks.settled ? (await store.requests(u.id, status === "retirada" ? "enviadas" : "recibidas")).find((r) => r.id === id) : undefined;
      if (!(await store.settleRequest(u.id, id, status, reply))) throw expected("Esa solicitud no existe o ya se resolvió.", 409);
      await store.audit(u.id, `request.${status}`, id);
      const other = row && (await store.userById(row.fromUser === u.id ? row.toUser : row.fromUser));
      if (row && other) await hooks.settled?.(u, other, { ...row, status, reply: reply ?? null, resolvedAt: Date.now() }, auto);
    },
  };
}
