/**
 * Servidor HTTP endurecido de la web: cabeceras (helmet, Permissions-Policy), límites de peticiones, cookies, carga de
 * archivos y un manejador de errores que nunca deja salir trazas, rutas ni textos internos. Lo usan el arranque
 * (index.ts) y las pruebas, así ambas corren con las mismas protecciones.
 */
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import type { z } from "zod";
import { MSG } from "../shared/messages.js";
import { firstError } from "../shared/schemas.js";
import type { Config } from "./config.js";
import { isExpected } from "./errors.js";
import type { UserRow } from "./store/db.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Persona de la sesión (la fija el hook de acceso, security/auth.ts). */
    user?: UserRow;
    csrf?: string;
    sessionHash?: string;
  }
  interface FastifyContextConfig {
    /** Rol mínimo de la ruta. Sin él, basta con tener sesión. */
    role?: "admin";
    /** Sin sesión de Linky: la ruta se autoriza sola con una llave o un código de un solo uso (ver puente/). */
    ownKey?: true;
  }
}

/** Respuesta de error con un mensaje corto y conocido (shared/messages.ts). */
export function bad(reply: FastifyReply, message: string, code = 400, extra: Record<string, string> = {}) {
  return reply.code(code).send({ error: message, ...extra });
}

/** Valida con el esquema compartido; si no pasa, responde 400 con su primer mensaje y devuelve null. */
export function parse<T>(schema: z.ZodType<T>, value: unknown, reply: FastifyReply): T | null {
  const r = schema.safeParse(value);
  if (!r.success) {
    void bad(reply, firstError(r.error));
    return null;
  }
  return r.data;
}

/**
 * Llave de los límites de peticiones: la sesión ya validada (el hook de acceso corre antes) o, sin sesión, la IP.
 * Nunca un valor que el cliente pueda inventar: una cookie distinta en cada intento no abre un cupo nuevo.
 */
export const rateLimitKey = (req: FastifyRequest) => (req.sessionHash ? `s:${req.sessionHash}` : `ip:${req.ip}`);

/** Cabeceras que nunca llegan al log (sesión, CSRF, credenciales). */
const LOG_REDACT = ["req.headers.cookie", "req.headers.authorization", "req.headers['x-linky-csrf']", "res.headers['set-cookie']"];

export async function createHttp(config: Config, opts: { logger?: boolean; logStream?: { write(line: string): unknown } } = {}): Promise<FastifyInstance> {
  const https = config.publicUrl.startsWith("https://");
  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.dev ? "info" : "warn", redact: LOG_REDACT, ...(opts.logStream ? { stream: opts.logStream } : {}) },
    bodyLimit: 1024 * 1024,
    // Recibir una petición completa (un adjunto grande por una red lenta cabe); la respuesta no tiene tope: el chat va en vivo.
    requestTimeout: 10 * 60_000,
    // Detrás del proxy TLS (un salto): la IP es la que él agrega, no la que el cliente ponga en X-Forwarded-For.
    trustProxy: https ? (_addr: string, hop: number) => hop < 1 : false,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "blob:", "data:"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        mediaSrc: ["'self'", "blob:"],
        workerSrc: ["'self'", "blob:"],
        // La página del puente de Google, en un marco oculto (puente/). Quien puede hablarle a Linky lo decide el mensaje, no el marco.
        frameSrc: config.ownMachine ? ["'self'"] : ["'self'", "https://script.google.com"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: https ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: "same-origin" },
    crossOriginResourcePolicy: { policy: "same-origin" },
    referrerPolicy: { policy: "no-referrer" },
    hsts: https ? { maxAge: 31536000, includeSubDomains: true } : false,
  });
  // Para saludar a la pestaña de Google que abre (puente/), la página de Linky no puede quedar aislada de ella. Solo la página, solo en
  // un servidor para otras personas; quien abra Linky sigue sin conservar su ventana.
  if (!config.ownMachine) {
    app.addHook("onSend", async (req, reply) => {
      if (!req.url.startsWith("/api/") && String(reply.getHeader("content-type")).startsWith("text/html")) reply.header("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    });
  }
  // Micrófono solo para esta página (dictado); cámara, geolocalización y demás, apagados.
  app.addHook("onSend", async (_req, reply) => {
    reply.header("Permissions-Policy", "microphone=(self), camera=(), geolocation=(), payment=(), usb=(), interest-cohort=()");
  });
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: "1 minute",
    keyGenerator: rateLimitKey,
    // La interfaz son varios archivos por persona y una oficina entera llega desde una sola dirección.
    allowList: (req) => req.method === "GET" && req.url.startsWith("/assets/"),
    errorResponseBuilder: (_req, ctx) => ({ statusCode: ctx.statusCode, error: MSG.tooMany }),
  });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: config.maxUploadBytes, files: 1, fields: 4, parts: 6 } });

  // Ningún error sale con trazas, rutas ni textos internos: solo un mensaje corto y conocido.
  const maxMb = Math.round(config.maxUploadBytes / 1024 / 1024);
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const code = err.code ?? "";
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    let message: string = MSG.internal;
    if (isExpected(err)) message = err.message;
    else if (status === 429) message = MSG.tooMany;
    else if (code === "FST_REQ_FILE_TOO_LARGE" || code === "FST_FILES_LIMIT" || code === "FST_PARTS_LIMIT") message = MSG.fileTooBig(maxMb);
    else if (code === "FST_ERR_CTP_BODY_TOO_LARGE" || status === 413) message = MSG.tooLarge;
    else if (code.startsWith("FST_ERR_CTP") || code === "FST_INVALID_MULTIPART_CONTENT_TYPE" || status === 400 || status === 415) message = MSG.invalid;
    else if (status === 404) message = MSG.notFound;
    if (status >= 500) req.log.error(err);
    if (!reply.sent) reply.code(status).send({ error: message });
  });
  return app;
}
