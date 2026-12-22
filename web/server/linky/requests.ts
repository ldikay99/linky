/**
 * Solicitudes de una persona a un líder: crear una HU, cerrar una actividad o lo que su rol no hace. Le llegan al que la
 * persona nombre (`para`) o, sin nombrarlo, al que eligió como suyo, al único que hay o al último al que le pidió algo; si no
 * se sabe, se le pregunta a cuál (sin ningún líder en Linky va a un admin). Aquí solo viaja el texto: el cambio en Azure lo hace el líder con su
 * propia credencial. Modo multi: en single no hay a quién pedirle.
 */
import type { LeaderRequest, LeaderRequests } from "../../shared/protocol.js";
import { asksLeader, isAdmin, leadsTeam, type Tenancy } from "../../shared/roles.js";
import { expected } from "../errors.js";
import type { RequestRow, RequestStatus, Store, UserRow } from "../store/db.js";

export type Requests = ReturnType<typeof createRequests>;

/** Quien avisa a las dos personas (ver work/people.ts). `auto`: la resolvió una automatización, que ya escribió lo suyo. */
export type RequestHooks = { chosen?: (by: UserRow, leader: UserRow) => Promise<void>; sent?: (from: UserRow, to: UserRow, row: RequestRow) => Promise<void>; settled?: (by: UserRow, other: UserRow, row: RequestRow, auto: boolean) => Promise<void> };

export function createRequests(store: Store, tenancy: Tenancy, hooks: RequestHooks = {}) {
  /** El líder que la persona eligió, si sigue activo. Nunca se supone uno. */
  async function leaderOf(u: UserRow): Promise<UserRow | null> {
    if (tenancy !== "multi" || !asksLeader(u.role)) return null;
    const own = u.leaderId ? await store.userById(u.leaderId) : null;
    return own && !own.disabledAt && own.id !== u.id ? own : null;
  }

  const plainText = (s: string | null | undefined) =>
    String(s ?? "")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .trim()
      .toLowerCase();
  const leaders = async (u: UserRow) => (await store.listUsers()).filter((x) => !x.disabledAt && x.id !== u.id && leadsTeam(x.role) && x.email !== "admin@linky.local");
  /** El líder que la persona nombra: por id, correo o nombre (todas sus palabras). */
  async function chosenLeader(u: UserRow, para: string): Promise<UserRow> {
    const q = plainText(para);
    const all = await leaders(u);
    const words = q.split(/\s+/).filter(Boolean);
    const found = all.filter((x) => x.id === para.trim() || plainText(x.email) === q || (words.length > 0 && words.every((w) => plainText(x.name).split(/\s+/).includes(w) || plainText(x.email).startsWith(w))));
    if (found.length === 1) return found[0];
    const names = all.map((x) => `${x.name || x.email}${x.email ? ` <${x.email}>` : ""}`).join(", ");
    throw expected(found.length ? `«${para}» coincide con varios líderes (${found.map((x) => x.name || x.email).join(", ")}): dime cuál.` : `No hay un líder «${para}» en Linky. Los que hay: ${names || "ninguno"}.`, 409);
  }
  /** El que eligió, el único que hay o el último al que le pidió; si no, se pregunta a cuál (no se manda a un admin que nadie lee). */
  async function assignedOrAsk(u: UserRow): Promise<UserRow | null> {
    const own = u.leaderId ? await store.userById(u.leaderId) : null;
    if (own && !own.disabledAt && own.id !== u.id) return own;
    const all = await leaders(u);
    const only = all.filter((x) => x.role === "lider");
    if (only.length === 1) return only[0];
    const last = (await store.requests(u.id, "enviadas", 1))[0]?.toUser;
    const again = all.find((x) => x.id === last);
    if (again) return again;
    if (all.length) throw expected(`¿A quién se la envío? ${all.map((x) => x.name || x.email).join(", ")}.`, 409);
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
    /** La persona elige su líder (id, correo o nombre) o lo quita (null). */
    async choose(u: UserRow, para: string | null): Promise<UserRow | null> {
      const leader = para ? await chosenLeader(u, para) : null;
      await store.updateUser(u.id, { leaderId: leader?.id ?? null });
      await store.audit(u.id, "leader.chosen", leader ? `eligió a ${leader.id}` : "sin líder");
      if (leader && leader.id !== u.leaderId) await hooks.chosen?.(u, leader);
      return leader;
    },
    /** El líder dice si quien lo eligió es de su equipo (le llega lo que comparte) o no (deja de tenerlo como líder). */
    async confirm(leader: UserRow, personId: string, yes: boolean): Promise<void> {
      const p = await store.userById(personId);
      if (!p || p.leaderId !== leader.id) throw expected("Esa persona no te tiene como su líder.", 409);
      await store.updateUser(p.id, yes ? { leaderConfirmed: true } : { leaderId: null });
      await store.audit(leader.id, "leader.confirmed", `${yes ? "confirmó" : "quitó"} a ${p.id}`);
    },
    /** `para`: id, correo o nombre del líder elegido (si la persona nombra uno). */
    async send(u: UserRow, text: string, items: number[], para?: string): Promise<{ id: string; lider: string }> {
      const leader = para?.trim() ? await chosenLeader(u, para) : await assignedOrAsk(u);
      if (!leader) throw expected("Aún no hay otra cuenta de líder en Linky a quien enviarle la solicitud.", 409);
      const id = await store.addRequest({ fromUser: u.id, toUser: leader.id, text, items });
      await store.audit(u.id, "request.sent", `para ${leader.id}`);
      await hooks.sent?.(u, leader, { id, fromUser: u.id, toUser: leader.id, text, items, status: "pendiente", reply: null, createdAt: Date.now(), resolvedAt: null });
      return { id, lider: leader.name || leader.email || "" };
    },
    /** Una solicitud que nace de un mensaje ya enviado: no se envía otra vez ni avisa aparte. */
    async open(u: UserRow, leader: UserRow, message: { id: string; text: string; items: number[] }): Promise<RequestRow> {
      const id = await store.addRequest({ fromUser: u.id, toUser: leader.id, text: message.text, items: message.items });
      await store.linkMessage(u.id, message.id, id);
      await store.audit(u.id, "request.sent", `para ${leader.id}`);
      return { id, fromUser: u.id, toUser: leader.id, text: message.text, items: message.items, status: "pendiente", reply: null, createdAt: Date.now(), resolvedAt: null };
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
