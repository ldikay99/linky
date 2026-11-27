/**
 * Plataforma (solo admin): estado de la base, el disco y los respaldos; respaldo y prueba de restauración a pedido.
 * La restauración NO se hace desde la web: es un comando del servidor (npm run web:respaldos -- restaurar).
 * El admin ve conteos y estados, nunca contenido de nadie ni rutas del servidor.
 */
import type { FastifyInstance } from "fastify";
import { MSG } from "../../shared/messages.js";
import type { PlatformHealth } from "../../shared/protocol.js";
import { bad } from "../http.js";
import type { Platform } from "./platform.js";

const ADMIN = { config: { role: "admin" as const } };
const LIMITED = { config: { ...ADMIN.config, rateLimit: { max: 6, timeWindow: "1 minute" } } };

/** Va ANTES que las demás rutas: un hook solo alcanza a las rutas registradas después. */
export function watchServerErrors(app: FastifyInstance, platform: Platform) {
  // Errores del servidor (5xx) por ruta y estado, sin parámetros ni contenido: alimentan la alerta de errores repetidos.
  app.addHook("onResponse", async (req, reply) => {
    if (reply.statusCode >= 500) platform.record("http", `${req.method} ${req.routeOptions?.url ?? "(sin ruta)"} respondió ${reply.statusCode}`);
  });
}

export function registerPlatformRoutes(app: FastifyInstance, platform: Platform) {
  app.get("/api/admin/platform", ADMIN, async (): Promise<PlatformHealth> => platform.health());

  /** Arranca en segundo plano; la interfaz consulta el estado hasta que `enCurso` sea falso. */
  app.post("/api/admin/backups/run", LIMITED, async (req, reply) => {
    if (platform.running) return bad(reply, MSG.backupBusy, 409);
    void platform.runBackup(req.user!.id, "manual");
    return reply.code(202).send({ ok: true });
  });

  app.post("/api/admin/backups/test", LIMITED, async (req, reply) => {
    if (platform.running) return bad(reply, MSG.backupBusy, 409);
    void platform.runRestoreTest(req.user!.id);
    return reply.code(202).send({ ok: true });
  });
}
