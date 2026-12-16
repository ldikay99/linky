/**
 * Lo que pasa, en vivo, para las pestañas abiertas de cada persona (GET /api/live, SSE). Vive en este proceso: quien no
 * está conectado lo encuentra después en sus mensajes y avisos guardados.
 */
import type { FastifyInstance } from "fastify";
import type { LiveEvent } from "../../shared/work.js";

type Client = { send: (e: LiveEvent) => void; end: () => void };
/** Cada conexión se renueva sola: al volver, el acceso se revisa otra vez (sesión vencida, cuenta desactivada). */
const MAX_MS = 30 * 60_000;
const PING_MS = 20_000;
const MAX_PER_USER = 20;

export type Live = ReturnType<typeof createLive>;

export function createLive() {
  const clients = new Map<string, Set<Client>>();
  return {
    publish(userId: string, e: LiveEvent) {
      for (const c of clients.get(userId) ?? []) c.send(e);
    },
    connected: (userId: string) => (clients.get(userId)?.size ?? 0) > 0,
    /** Cierra las conexiones de la persona (salió o cambió su acceso): las que sigan teniendo sesión vuelven solas. */
    drop(userId: string) {
      for (const c of [...(clients.get(userId) ?? [])]) c.end();
    },
    stop() {
      for (const set of [...clients.values()]) for (const c of [...set]) c.end();
    },
    register(app: FastifyInstance) {
      app.get("/api/live", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, (req, reply) => {
        const userId = req.user!.id;
        const set = clients.get(userId) ?? new Set<Client>();
        clients.set(userId, set);
        // Una persona con muchas pestañas sin reparto: la más vieja cede el lugar.
        if (set.size >= MAX_PER_USER) [...set][0].end();
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff" });
        res.write("retry: 3000\n\n");
        const ping = setInterval(() => !res.destroyed && res.write(": ping\n\n"), PING_MS);
        const limit = setTimeout(() => client.end(), MAX_MS);
        const client: Client = {
          send: (e) => void (!res.destroyed && res.write(`data: ${JSON.stringify(e)}\n\n`)),
          end: () => {
            leave();
            res.end();
          },
        };
        const leave = () => {
          clearInterval(ping);
          clearTimeout(limit);
          set.delete(client);
          if (!set.size && clients.get(userId) === set) clients.delete(userId);
        };
        res.once("close", leave);
        set.add(client);
      });
      // Al salir o cambiar la contraseña, ninguna pestaña de otra sesión sigue recibiendo.
      app.addHook("onResponse", async (req, reply) => {
        if (req.user && reply.statusCode < 300 && req.method === "POST" && /^\/api\/auth\/(logout|logout-all|password)$/.test(req.routeOptions.url ?? "")) this.drop(req.user.id);
      });
      app.addHook("preClose", async () => this.stop());
    },
  };
}
