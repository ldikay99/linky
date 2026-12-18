/**
 * Servidor web de Linky: API + interfaz compilada, en un solo proceso Node/TypeScript.
 * Por defecto escucha solo en loopback; fuera de loopback exige https (proxy TLS) y clave maestra por entorno.
 */
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MSG } from "../shared/messages.js";
import fastifyStatic from "@fastify/static";
import type { FastifyReply } from "fastify";
import { killAllChildren, warmUp } from "../../agent/lib/mcp/server.js";
import { closeOcr } from "./files/ocr.js";
import { createAiHub } from "./ai/hub.js";
import { loadConfig, masterKeyWarnings } from "./config.js";
import { createFiles } from "./files/files.js";
import { sweepEvidence } from "./linky/evidence.js";
import { createHttp } from "./http.js";
import { createMemory } from "./memory/memory.js";
import { createConnectors } from "./linky/connectors.js";
import { createWorkspaces } from "./linky/workspace.js";
import { createPlatform } from "./backup/platform.js";
import { purgeGoogle } from "./puente/index.js";
import { registerRoutes } from "./routes.js";
import { createAuth } from "./security/auth.js";
import { KeyRing, resolveMasterKey } from "./security/crypto.js";
import { attachSecretAccessLog, startSecretAccessLog, stopSecretAccessLog } from "./security/secretAccess.js";
import { openStore } from "./store/db.js";
import { onUnreadable } from "./store/unreadable.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(HERE, "../dist");

async function main() {
  // Accesos a secretos de este proceso y de sus llamadas al CLI: a la auditoría de la web (ver security/secretAccess.ts).
  startSecretAccessLog();
  const config = loadConfig();
  // La clave se comprueba contra la base antes de servir nada: sin la suya, la web no arranca (ver store/keyCheck.ts).
  const master = await resolveMasterKey(config.masterKey, config.masterKeySource);
  const keys = new KeyRing(master.key);
  const store = await openStore(config.dataDir, keys, config.database, master);
  await attachSecretAccessLog(store, (e) => process.stderr.write(`No se pudo registrar un acceso a secretos: ${e.message}\n`));
  const files = createFiles(config.dataDir, keys, store, { maxUploadBytes: config.maxUploadBytes, ...config.files });
  const workspaces = createWorkspaces(config, keys, store);
  // Proveedores de IA: los del panel del admin (cifrados en la base) o, sin ninguno, los del entorno.
  const ai = createAiHub({ config, store });
  await ai.ready;
  const stopWatch = ai.watch();
  const memory = createMemory(store, () => ai.embedder, (userId, tokens) => ai.embedUsed?.(userId, tokens));
  const connectors = createConnectors();
  const auth = createAuth(config, store);
  const platform = createPlatform(config, store);

  const app = await createHttp(config);
  // Filas que no abren con la clave actual: se omiten en las lecturas y van al log una vez, con su conteo.
  onUnreadable((n) => app.log.warn({ tabla: n.tabla, filas: n.nuevas, total: n.total }, "filas cifradas que no abren con la clave maestra actual: se omiten (npm run web:mantenimiento -- ilegibles)"));
  if (store.keyCheck?.estado === "nueva") app.log.info("clave maestra nueva para una base vacía: guardada en el llavero del sistema; guarda una copia aparte");
  if (store.keyCheck?.estado === "muestra") app.log.info({ probadas: store.keyCheck.probadas }, "clave maestra comprobada con los datos de la base; desde ahora se comprueba con su testigo");
  for (const w of masterKeyWarnings(config)) app.log.warn(w);
  // Memoria anterior al índice de términos: indexada al abrir el almacén. Solo conteos en el log.
  if (store.reindexed.indexed) app.log.info({ memoria: store.reindexed }, "memoria indexada para la búsqueda en la base");
  if (store.reindexed.failed) app.log.warn({ memoria: store.reindexed }, "algunas filas de memoria no se pudieron indexar; se reintenta en el próximo arranque");
  auth.register(app);
  const { jobs, work, reminders, keepRipor } = registerRoutes(app, { config, ai, store, files, workspaces, memory, platform }, connectors);
  auth.notifyWith((userId, body) => work.notices.send(userId, "cuenta", body));

  if (existsSync(DIST)) {
    await app.register(fastifyStatic, { root: DIST, index: false, maxAge: "1y", immutable: true, serveDotFiles: false });
    const indexHtml = path.join(DIST, "index.html");
    // Se busca en disco en cada petición: si la interfaz se compila de nuevo con Linky encendida, la página y su código
    // siguen siendo de la misma versión.
    // Rutas de la app (SPA): siempre index.html sin caché; /api desconocido responde 404 JSON.
    const page = (reply: FastifyReply) => reply.header("Cache-Control", "no-store").sendFile("index.html", path.dirname(indexHtml), { maxAge: 0, immutable: false });
    app.get("/", (_req, reply) => page(reply));
    app.setNotFoundHandler((req, reply) => {
      // Un archivo que ya no existe es un 404, nunca la página: el navegador la tomaría por código y quedaría en blanco.
      if (/^\/(api|assets)\//.test(req.url) || (req.method !== "GET" && req.method !== "HEAD")) return reply.code(404).send({ error: MSG.notFound });
      return page(reply);
    });
  } else {
    app.get("/", async (_req, reply) => reply.type("text/plain; charset=utf-8").send("Interfaz sin compilar: ejecuta npm run build en web/ (o npm run dev)."));
  }

  // Owner (modo single): se crea la primera vez con el usuario del sistema. En modo multi no hay owner:
  // la primera cuenta admin se crea con la herramienta de cuentas (ver web/README.md).
  if (config.tenancy === "single" && !(await store.owner())) {
    // En contenedores el usuario del sistema no es la persona: el nombre real llega al conectar Azure.
    const os = userInfo().username;
    await store.createUser(process.env.LINKY_WEB_OWNER_NAME?.trim() || (["node", "root", "app"].includes(os) ? "" : os), null, "owner");
  }
  await store.purgeExpired(config.idleMs);
  // Ninguna copia descifrada de una foto de evidencia sobrevive a un reinicio.
  await sweepEvidence(config.dataDir).catch((e: Error) => app.log.warn({ err: e.message }, "no se pudieron borrar las copias descifradas de evidencias"));
  setInterval(() => void store.purgeExpired(config.idleMs).catch((e: Error) => (platform.record("mantenimiento", "No se pudieron purgar las sesiones vencidas."), app.log.warn({ err: e.message }, "no se pudieron purgar las sesiones vencidas"))), 3600_000).unref();
  // Adjuntos: recifrado del formato anterior y limpieza (vencidos, huérfanos, sin registro). Solo conteos en el log.
  const maintainFiles = () =>
    files
      .maintain()
      .then((m) => {
        if (m.upgraded || m.purged || m.swept || m.missing) app.log.info({ adjuntos: m }, "mantenimiento de adjuntos");
        if (m.failed) app.log.warn({ adjuntos: m }, "algunos adjuntos no se pudieron recifrar o limpiar; se reintenta en la próxima pasada");
      })
      .catch((e: Error) => (platform.record("mantenimiento", "No se pudo hacer el mantenimiento de adjuntos."), app.log.warn({ err: e.message }, "no se pudo hacer el mantenimiento de adjuntos")));
  await maintainFiles();
  setInterval(() => void maintainFiles(), 3600_000).unref();

  await app.listen({ host: config.host, port: config.port });
  // Las herramientas quedan listas antes de la primera pregunta.
  void warmUp().catch(() => undefined);
  platform.start(app.log);
  if (config.reminders) reminders.start();
  work.automations.start();
  keepRipor.start();
  const purge = () => void purgeGoogle(store).catch((e: Error) => app.log.warn({ err: e.message }, "no se pudo purgar lo leído de Google"));
  purge();
  setInterval(purge, 3600_000).unref();
  const url = config.dev ? config.publicUrl.replace(`:${config.port}`, ":5173") : config.publicUrl;
  process.stdout.write(`\n  Linky web lista en ${url}\n\n`);
  if (config.openBrowser) openInBrowser(url);
  if (ai.problem) app.log.warn(ai.problem);
  for (const w of store.warnings) app.log.warn(w);
  if (store.migration.applied.length) {
    const sobre = store.migration.existing ? " sobre una base existente" : "";
    process.stdout.write(`  Base de datos (${store.backend}) en la versión ${store.migration.version}: migraciones ${store.migration.applied.join(", ")} aplicadas${sobre}.\n\n`);
  }

  const stop = async () => {
    stopWatch();
    reminders.stop();
    keepRipor.stop();
    work.automations.stop();
    work.live.stop();
    // Primero los chats que trabajan (guardan lo que llevan y dejan terminar una escritura aprobada); luego, los procesos.
    await jobs.shutdown();
    killAllChildren();
    await closeOcr();
    platform.stop();
    await app.close().catch(() => undefined);
    await stopSecretAccessLog().catch(() => undefined);
    await store.close().catch(() => undefined);
    process.exit(0);
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => void stop());
}

function openInBrowser(url: string) {
  const [cmd, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  execFile(cmd, args as string[], { windowsHide: true }, () => undefined);
}

main().catch((e) => {
  process.stderr.write(`Linky web no pudo arrancar: ${(e as Error).message}\n`);
  killAllChildren();
  process.exit(1);
});
