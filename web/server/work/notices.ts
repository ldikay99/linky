/**
 * Avisos de la persona: se guardan cifrados y llegan en vivo. La notificación del navegador y el sonido los pone la
 * interfaz según lo que la persona eligió en ese navegador.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { WorkSchemas, type Notice, type NoticeKind, type NoticesView } from "../../shared/work.js";
import { parse } from "../http.js";
import type { Store } from "../store/db.js";
import type { NoticeBody, NoticeRow } from "../store/work.js";
import type { Live } from "./live.js";

const view = (n: NoticeRow): Notice => ({ id: n.id, clase: n.kind, titulo: n.title, texto: n.text, enlace: n.link, creado: n.createdAt, leido: n.readAt !== null, ...(n.run ? { ejecucion: n.run } : {}) });
const clip = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n)}…` : s);

export type Notices = ReturnType<typeof createNotices>;

export function createNotices(store: Store, live: Live) {
  const list = async (userId: string): Promise<NoticesView> => {
    const [rows, sinLeer] = await Promise.all([store.notices(userId), store.unreadNotices(userId)]);
    return { avisos: rows.map(view), sinLeer };
  };
  return {
    list,
    async send(userId: string, kind: NoticeKind, body: NoticeBody): Promise<void> {
      const row = await store.addNotice(userId, kind, { ...body, text: clip(body.text) });
      live.publish(userId, { tipo: "aviso", aviso: view(row) });
    },
    /** Solo para este momento: un mensaje nuevo ya queda sin leer en Mensajes. */
    flash(userId: string, kind: NoticeKind, body: NoticeBody): void {
      live.publish(userId, { tipo: "aviso", aviso: { id: randomUUID(), clase: kind, titulo: body.title, texto: clip(body.text), enlace: body.link, creado: Date.now(), leido: false } });
    },
    /** Los avisos de lo que la persona ya está mirando. */
    async seen(userId: string, match: (n: NoticeRow) => boolean): Promise<void> {
      const ids = (await store.notices(userId, 200)).filter((n) => n.readAt === null && match(n)).map((n) => n.id);
      if (ids.length && (await store.readNotices(userId, ids))) live.publish(userId, { tipo: "cambio", de: "avisos" });
    },
    register(app: FastifyInstance) {
      const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
      app.get("/api/notices", perMinute(120), async (req) => list(req.user!.id));
      app.post("/api/notices/read", perMinute(120), async (req, reply) => {
        const b = parse(WorkSchemas.noticesRead, req.body ?? {}, reply);
        if (!b) return;
        await store.readNotices(req.user!.id, b.ids);
        live.publish(req.user!.id, { tipo: "cambio", de: "avisos" });
        return list(req.user!.id);
      });
      app.post("/api/notices/test", perMinute(10), async (req) => {
        this.flash(req.user!.id, "recordatorio", { title: "Aviso de prueba", text: "Así te avisa Linky cuando algo te necesita.", link: null });
        return { ok: true };
      });
    },
  };
}
