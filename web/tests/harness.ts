/**
 * La web de las pruebas por HTTP: el servidor con sus rutas reales (acceso, chat, archivos, admin) sobre un store de
 * prueba, y un navegador que guarda la cookie de sesión y el CSRF como la interfaz. Lo usan las pruebas de acceso, de
 * seguridad y de punta a punta.
 */
import { randomBytes } from "node:crypto";
import type { Writable } from "node:stream";
import Fastify, { type FastifyInstance, type RouteOptions } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { expect } from "vitest";
import { MSG } from "../shared/messages.js";
import type { AdminUser, StreamEvent } from "../shared/protocol.js";
import type { AssignableRole } from "../shared/roles.js";
import { createAi, type Ai } from "../server/ai/providers.js";
import { loadConfig, type Config } from "../server/config.js";
import { runCuentas } from "../server/cuentas.js";
import { createFiles } from "../server/files/files.js";
import { createHttp } from "../server/http.js";
import { createConnectors } from "../server/linky/connectors.js";
import type { HoursReports } from "../server/linky/hoursReport.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { createMemory } from "../server/memory/memory.js";
import type { Incorporation } from "../server/incorporacion.js";
import type { Reminders } from "../server/reminders/reminders.js";
import { registerRoutes } from "../server/routes.js";
import { DEVICE_COOKIE, SESSION_COOKIE, cookieName, createAuth } from "../server/security/auth.js";
import type { Argon2Params } from "../server/security/password.js";
import type { OpenedStore } from "../server/store/db.js";
import { PG, openTestStore, type Backend, type TestStore } from "./stores.js";

/** Parámetros bajos solo para que las pruebas sean rápidas; los de producción se prueban en password.test.ts. */
export const FAST: Argon2Params = { memoryKiB: 1024, passes: 1, parallelism: 1 };
export const HOST = "127.0.0.1:4780";
export const ORIGIN = `http://${HOST}`;
export const GOOD = "una frase larga que solo yo sé";

export type Workspaces = ReturnType<typeof createWorkspaces>;
export type App = { app: FastifyInstance; store: OpenedStore; config: Config; t: TestStore; routes: RouteOptions[]; workspaces: Workspaces; connectors: ReturnType<typeof createConnectors> };

export type AppExtras = {
  /** Proveedor de IA de la prueba (p. ej. un modelo simulado); por defecto, el de la configuración (ninguno). */
  ai?: Ai;
  /** IA armada sobre el store de la prueba (p. ej. el hub de proveedores con modelos y fetch simulados). */
  aiFor?: (store: OpenedStore, config: Config) => Ai;
  /** Ajusta los espacios de Linky (p. ej. el entorno con el que corre el CLI). */
  workspaces?: (base: Workspaces) => Workspaces;
  /** Recordatorios de la prueba (p. ej. con reloj y revisor simulados); por defecto, los reales sin planificador. */
  reminders?: (ctx: { store: OpenedStore; workspaces: Workspaces }) => Reminders;
  /** Destino del log del servidor endurecido (solo con `hardened`). */
  logStream?: Writable;
  /** Fuente del informe de horas (p. ej. una en memoria); por defecto, el CLI de cada persona. */
  hours?: HoursReports;
  /** Incorporación del área (p. ej. con las herramientas simuladas); por defecto, el diagnóstico de cada persona. */
  incorporation?: Incorporation;
  /** Reloj y revisor de solicitudes simulados, y lo que arman las rutas (mensajes, automatizaciones). */
  workOptions?: Parameters<typeof registerRoutes>[1]["workOptions"];
  /** Esperas y límites del puente de Google. */
  puente?: Parameters<typeof registerRoutes>[1]["puente"];
  onRoutes?: (r: ReturnType<typeof registerRoutes>) => void;
  /** Interfaz compilada que se sirve como en el arranque (index.ts): archivos estáticos y la SPA en cualquier ruta. */
  staticDir?: string;
  /** Vuelve a encender esa web, ya apagada, con su base y su configuración. */
  restart?: App;
};

/** `hardened`: el servidor del arranque (límites de peticiones y manejador de errores); si no, Fastify con cookies. */
export async function makeApp(
  backend: Backend,
  tenancy: "single" | "multi",
  overrides: Partial<Config> = {},
  params: Argon2Params = FAST,
  hardened = false,
  extras: AppExtras = {},
): Promise<App> {
  const t = extras.restart?.t ?? (await openTestStore(backend));
  const env = { LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: tenancy, LINKY_WEB_MASTER_KEY: randomBytes(32).toString("base64"), LINKY_WEB_SECRET_BACKEND: "vault" };
  // La plataforma (respaldos) respalda la misma base que el store de la prueba (en PostgreSQL, su esquema propio).
  const database = t.backend === "postgres" ? { ...PG!, schema: t.schema } : null;
  const config = extras.restart?.config ?? { ...loadConfig(env), database, ...overrides };
  const ai = extras.aiFor?.(t.store, config) ?? extras.ai ?? createAi(config);
  const app = hardened ? await createHttp(config, extras.logStream ? { logStream: extras.logStream } : { logger: false }) : Fastify();
  if (!hardened) await app.register(cookie);
  // Todas las rutas registradas (las de la API y la de prueba), para recorrerlas sin depender de una lista a mano.
  const routes: RouteOptions[] = [];
  app.addHook("onRoute", (r) => void routes.push(r));
  const base = createWorkspaces(config, t.keys, t.store);
  const workspaces = extras.workspaces ? extras.workspaces(base) : base;
  createAuth(config, t.store, { passwordParams: params }).register(app);
  const connectors = createConnectors();
  const built = registerRoutes(app, { workOptions: extras.workOptions, puente: extras.puente, config, ai, store: t.store, passwordParams: params, files: createFiles(t.dir, t.keys, t.store, { maxUploadBytes: config.maxUploadBytes, ...config.files }), workspaces, memory: createMemory(t.store, ai.embedder), hours: extras.hours, incorporation: extras.incorporation, reminders: extras.reminders?.({ store: t.store, workspaces }) }, connectors);
  extras.onRoutes?.(built);
  app.get("/api/prueba", async (req) => ({ user: req.user?.id, csrf: req.csrf }));
  if (extras.staticDir) {
    await app.register(fastifyStatic, { root: extras.staticDir, index: false, wildcard: false, serveDotFiles: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || (req.method !== "GET" && req.method !== "HEAD")) return reply.code(404).send({ error: MSG.notFound });
      return reply.header("Cache-Control", "no-store").sendFile("index.html");
    });
  }
  await app.ready();
  return { app, store: t.store, config, t, routes, workspaces, connectors };
}

export type Reply = { status: number; body: Record<string, unknown>; events: StreamEvent[]; cookie?: { name: string; value: string; [attr: string]: unknown }; headers: Record<string, unknown>; raw: string };

/** Eventos de una respuesta SSE del chat. */
export const sseEvents = (raw: string): StreamEvent[] =>
  raw
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)) as StreamEvent);

/** Navegador de prueba: guarda la cookie de sesión y el CSRF como lo hace la interfaz. */
export class Browser {
  sid: string | null = null;
  /** Cookie del equipo conocido y navegador que dice ser. */
  device: string | null = null;
  agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  csrf = "";
  constructor(
    readonly a: App,
    readonly ip = "203.0.113.10",
  ) {}
  async req(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown): Promise<Reply> {
    const headers: Record<string, string> = { host: HOST, "user-agent": this.agent };
    const [sidName, deviceName] = [cookieName(this.a.config, SESSION_COOKIE), cookieName(this.a.config, DEVICE_COOKIE)];
    const jar = [this.sid && `${sidName}=${this.sid}`, this.device && `${deviceName}=${this.device}`].filter(Boolean);
    if (jar.length) headers.cookie = jar.join("; ");
    if (method !== "GET") Object.assign(headers, { origin: ORIGIN, "x-linky-csrf": this.csrf, "content-type": "application/json" });
    const r = await this.a.app.inject({ method, url, headers, remoteAddress: this.ip, ...(method !== "GET" ? { payload: JSON.stringify(payload ?? {}) } : {}) });
    const set = r.cookies.find((c) => c.name === sidName);
    if (set) this.sid = set.value || null;
    this.device = r.cookies.find((c) => c.name === deviceName)?.value ?? this.device;
    const type = String(r.headers["content-type"] ?? "");
    const sse = type.startsWith("text/event-stream");
    const body = type.startsWith("application/json") && r.body ? (JSON.parse(r.body) as Record<string, unknown>) : {};
    if (typeof body.csrf === "string") this.csrf = body.csrf;
    return { status: r.statusCode, body, events: sse ? sseEvents(r.body) : [], cookie: set, headers: r.headers, raw: r.body };
  }
  login(email: string, password: string) {
    return this.req("POST", "/api/auth/login", { email, password });
  }
  async session() {
    const r = await this.req("GET", "/api/session");
    if (r.status === 200) this.csrf = String(r.body.csrf);
    return r;
  }
}

/** Contraseña inicial que entrega el admin (la persona la cambia al entrar). */
export const INITIAL = "clave inicial que entrega 4780";

/** Primera entrada: con la contraseña inicial y cambiándola por GOOD, como lo pide la interfaz. */
export async function firstLogin(b: Browser, email: string, initial: string) {
  expect((await b.login(email, initial)).status).toBe(200);
  expect((await b.session()).body.user).toMatchObject({ mustChangePassword: true });
  expect((await b.req("POST", "/api/auth/password", { current: initial, next: GOOD })).status).toBe(200);
  expect((await b.session()).status).toBe(200);
}

/** Primera cuenta admin por la herramienta de cuentas, con su contraseña inicial ya cambiada. */
export async function bootstrapAdmin(a: App, email = "admin@empresa.co", name = "Administración del área") {
  const r = await runCuentas(["admin", "--correo", email, "--nombre", name], { config: a.config, store: a.store, passwordParams: FAST });
  expect(r.ok).toBe(true);
  const initial = r.lines.join("\n").match(/Contraseña inicial[^:]*: (\S+)/)![1];
  const b = new Browser(a, "198.51.100.1");
  await firstLogin(b, email, initial);
  return b;
}

/** `leaderId`: el líder que la persona elige después de entrar. */
export type NewMember = { role?: AssignableRole; leaderId?: string | null };

/** El admin crea a la persona con usuario y contraseña inicial; ella entra y la cambia. */
export async function addMember(a: App, admin: Browser, email: string, name = "Persona Miembro", ip?: string, { leaderId, ...extra }: NewMember = {}) {
  const r = await admin.req("POST", "/api/admin/users", { name, email, role: "usuario", password: INITIAL, ...extra });
  expect(r.status).toBe(200);
  const user = r.body as unknown as AdminUser;
  const b = new Browser(a, ip);
  await firstLogin(b, email, INITIAL);
  if (leaderId) expect((await b.req("PUT", "/api/me/leader", { lider: leaderId })).status).toBe(200);
  // Y el líder lo confirma.
  if (leaderId) await a.store.updateUser(user.id, { leaderConfirmed: true });
  return { browser: b, user };
}
