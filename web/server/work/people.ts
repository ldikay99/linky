/**
 * Mensajes uno a uno entre las personas del área (modo multi; en single no hay con quién). La solicitud al líder viaja
 * como un mensaje más, con su estado. Solo los leen quien escribe y quien recibe, y van cifrados.
 */
import type { FastifyInstance } from "fastify";
import { MSG } from "../../shared/messages.js";
import { leadsTeam, type Tenancy } from "../../shared/roles.js";
import { WorkSchemas, type LeaderRulesView, type PeopleConversation, type PeopleMessage, type PeopleView, type PersonRef } from "../../shared/work.js";
import { expected } from "../errors.js";
import { bad, parse } from "../http.js";
import { createRequests } from "../linky/requests.js";
import type { RequestRow, Store, UserRow } from "../store/db.js";
import type { MessageRow } from "../store/work.js";
import type { Live } from "./live.js";
import type { Notices } from "./notices.js";

const PAGE = 50;
const nameOf = (u: UserRow) => u.name || u.email || "Sin nombre";
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
/** El texto con las HU y Tasks que no nombra ya. */
const about = (text: string, items: number[]) => {
  const rest = items.filter((i) => !new RegExp(`#${i}\\b`).test(text));
  return `${text}${rest.length ? ` (${rest.map((i) => `#${i}`).join(", ")})` : ""}`;
};

/** Lo que las automatizaciones del líder hacen con lo que llega (ver requestRule.ts). */
export type Incoming = { request?: (leader: UserRow, from: UserRow, request: RequestRow) => void; message?: (to: UserRow, from: UserRow) => void; /** ¿Hay una regla de ese líder que revise las solicitudes de esta persona? */ attends?: (leader: UserRow, from: UserRow) => Promise<boolean>; /** Las reglas con que ese líder revisa sus solicitudes (solo lectura). */ rules?: (leader: UserRow, from: UserRow) => Promise<LeaderRulesView | null> };

export type People = ReturnType<typeof createPeople>;

export function createPeople(deps: { store: Store; live: Live; notices: Notices; tenancy: Tenancy }) {
  const { store, live, notices, tenancy } = deps;
  const incoming: Incoming = {};

  const requests = createRequests(store, tenancy, {
    async sent(from, to, row) {
      await deliver(from, to, { text: row.text, items: row.items, requestId: row.id }, row);
      await notices.send(to.id, "solicitud", { title: `${nameOf(from)} te pide algo`, text: about(row.text, row.items), link: { tipo: "mensajes", persona: from.id } });
      incoming.request?.(to, from, row);
    },
    async settled(by, other, row, auto) {
      for (const id of [by.id, other.id]) live.publish(id, { tipo: "cambio", de: "mensajes" });
      if (row.status === "retirada" || auto) return;
      await notices.send(other.id, "solicitud", {
        title: row.status === "hecha" ? `${nameOf(by)} resolvió tu solicitud` : `${nameOf(by)} no pudo con tu solicitud`,
        text: row.reply || about(row.text, row.items),
        link: { tipo: "mensajes", persona: by.id },
      });
    },
  });

  const active = async (): Promise<UserRow[]> => (tenancy === "multi" ? (await store.listUsers()).filter((u) => !u.disabledAt) : []);
  const ref = (me: UserRow, leaderId: string | null, u: UserRow): PersonRef => ({ id: u.id, nombre: nameOf(u), correo: u.email, rol: u.role, miLider: u.id === leaderId, miEquipo: u.leaderId === me.id });

  /** Estado al día de las solicitudes entre dos personas, por id. */
  async function requestsWith(me: string): Promise<Map<string, RequestRow>> {
    const [a, b] = await Promise.all([store.requests(me, "recibidas"), store.requests(me, "enviadas")]);
    return new Map([...a, ...b].map((r) => [r.id, r]));
  }
  const view = (m: MessageRow, known: Map<string, RequestRow>): PeopleMessage => {
    const r = m.requestId ? known.get(m.requestId) : undefined;
    return { id: m.id, de: m.fromUser, para: m.toUser, texto: m.text, items: m.items, automatico: m.auto, ...(r ? { solicitud: { id: r.id, estado: r.status, respuesta: r.reply } } : {}), creado: m.createdAt, leido: m.readAt !== null };
  };

  async function deliver(from: UserRow, to: UserRow, body: { text: string; items: number[]; requestId?: string; auto?: boolean }, request?: RequestRow): Promise<PeopleMessage> {
    const row = await store.addMessage({ fromUser: from.id, toUser: to.id, ...body });
    const mensaje = view(row, new Map(request ? [[request.id, request]] : []));
    live.publish(to.id, { tipo: "mensaje", con: from.id, mensaje });
    live.publish(from.id, { tipo: "mensaje", con: to.id, mensaje });
    if (!request) notices.flash(to.id, "mensaje", { title: nameOf(from), text: about(body.text, body.items), link: { tipo: "mensajes", persona: from.id } });
    return mensaje;
  }

  async function other(me: UserRow, id: string): Promise<UserRow> {
    const u = tenancy === "multi" && id !== me.id ? await store.userById(id) : null;
    if (!u) throw expected("Esa persona no está en Linky.", 404);
    return u;
  }

  async function threads(me: UserRow): Promise<PeopleView> {
    const [users, rows, known, leader] = await Promise.all([tenancy === "multi" ? store.listUsers() : [], store.threads(me.id), requestsWith(me.id), requests.leaderOf(me)]);
    const byId = new Map(users.map((u) => [u.id, u]));
    const talked = rows.flatMap((t) => {
      const u = byId.get(t.other);
      return u ? [{ persona: ref(me, leader?.id ?? null, u), ultimo: view(t.last, known), sinLeer: t.unread }] : [];
    });
    const seen = new Set([me.id, ...talked.map((t) => t.persona.id)]);
    const rest = users.filter((u) => !u.disabledAt && !seen.has(u.id)).map((u) => ({ persona: ref(me, leader?.id ?? null, u), ultimo: null, sinLeer: 0 }));
    const weight = (p: PersonRef) => (p.miLider ? 0 : p.miEquipo ? 1 : 2);
    rest.sort((a, b) => weight(a.persona) - weight(b.persona) || a.persona.nombre.localeCompare(b.persona.nombre));
    return { hilos: [...talked, ...rest], sinLeer: talked.reduce((n, t) => n + t.sinLeer, 0) };
  }

  async function conversation(me: UserRow, id: string, before?: number): Promise<PeopleConversation> {
    const u = await other(me, id);
    const [rows, known, leader] = await Promise.all([store.messages(me.id, id, { before, limit: PAGE + 1 }), requestsWith(me.id), requests.leaderOf(me)]);
    return { persona: ref(me, leader?.id ?? null, u), mensajes: rows.slice(0, PAGE).reverse().map((m) => view(m, known)), hayMas: rows.length > PAGE, ...(leader?.id === id ? await attending(u, me) : {}) };
  }
  /** Si su líder revisa sus solicitudes con una regla, y con qué reglas. */
  async function attending(leader: UserRow, me: UserRow): Promise<Pick<PeopleConversation, "atiende" | "reglas">> {
    if (!(await incoming.attends?.(leader, me))) return {};
    const reglas = await incoming.rules?.(leader, me);
    return { atiende: true, ...(reglas ? { reglas } : {}) };
  }

  async function send(me: UserRow, id: string, text: string, items: number[] = [], asRequest = false): Promise<PeopleMessage> {
    const to = await other(me, id);
    if (to.disabledAt) throw expected(`${nameOf(to)} ya no tiene una cuenta activa en Linky.`, 409);
    // A un líder con una automatización que atiende a esta persona, un mensaje sin solicitud pendiente cuenta como solicitud:
    // así la atiende, sin importar el rol de quien escribe ni si lo tiene a cargo. Con una pendiente, es la respuesta a ella.
    // Un «gracias» justo después de resolverla no es otra solicitud: media hora después de la última, sí.
    const recent = (r: { status: string; resolvedAt: number | null }) => r.status === "pendiente" || (r.resolvedAt !== null && Date.now() - r.resolvedAt < 30 * 60_000);
    const toRule = !asRequest && leadsTeam(to.role) && (await incoming.attends?.(to, me)) && !(await store.requests(me.id, "enviadas", 30)).some((r) => r.toUser === to.id && recent(r));
    if (asRequest || toRule) {
      if (!leadsTeam(to.role)) throw expected("Las solicitudes van a un líder: a otras personas escríbeles un mensaje.", 409);
      const r = await requests.send(me, text, items, to.id);
      const sent = (await store.messages(me.id, id, { limit: 10 })).find((m) => m.requestId === r.id);
      if (sent) return view(sent, await requestsWith(me.id));
    }
    const m = await deliver(me, to, { text, items });
    incoming.message?.(to, me);
    return m;
  }

  async function read(me: UserRow, id: string): Promise<void> {
    if (await store.readMessages(me.id, id)) {
      live.publish(id, { tipo: "leido", por: me.id });
      live.publish(me.id, { tipo: "cambio", de: "mensajes" });
    }
    await notices.seen(me.id, (n) => n.link?.tipo === "mensajes" && n.link.persona === id);
  }

  return {
    requests,
    incoming,
    threads,
    conversation,
    send,
    read,
    active,
    /** Un mensaje que escribe el asistente en nombre de la persona. */
    sendAuto: (from: UserRow, to: UserRow, text: string, items: number[] = []) => deliver(from, to, { text, items, auto: true }),
    /** Por id, correo o nombre, para el asistente. */
    async find(me: UserRow, query: string): Promise<UserRow> {
      const q = plain(query.replace(/^@/, ""));
      const users = (await active()).filter((u) => u.id !== me.id);
      if (/^(mi )?lider$/.test(q)) {
        const l = await requests.leaderOf(me);
        if (l) return l;
      }
      const exact = users.filter((u) => u.id === query || plain(u.email ?? "") === q || plain(nameOf(u)) === q);
      const hits = exact.length ? exact : users.filter((u) => plain(nameOf(u)).includes(q));
      if (hits.length === 1) return hits[0];
      throw expected(hits.length ? `«${query}» coincide con ${hits.map(nameOf).join(", ")}: usa el correo.` : `No encontré a «${query}» entre las personas de Linky.`, 404);
    },
    register(app: FastifyInstance) {
      const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
      app.get("/api/people", perMinute(120), async (req) => threads(req.user!));
      app.get("/api/people/:id/messages", perMinute(120), async (req, reply) => {
        const p = parse(WorkSchemas.byId, req.params, reply);
        const q = p && parse(WorkSchemas.messagesQuery, req.query, reply);
        return p && q ? conversation(req.user!, p.id, q.before) : undefined;
      });
      app.post("/api/people/:id/messages", perMinute(60), async (req, reply) => {
        if (tenancy !== "multi") return bad(reply, MSG.notFound, 404);
        const p = parse(WorkSchemas.byId, req.params, reply);
        const b = p && parse(WorkSchemas.message, req.body, reply);
        return p && b ? send(req.user!, p.id, b.texto, b.items, b.solicitud) : undefined;
      });
      app.post("/api/people/:id/read", perMinute(240), async (req, reply) => {
        const p = parse(WorkSchemas.byId, req.params, reply);
        if (!p) return;
        await read(req.user!, p.id);
        return { ok: true };
      });
    },
  };
}
