/**
 * La cuenta del área para Google Chat (shared/areaChat.ts): la conecta el admin o un líder en Conectores, aparte de la cuenta de
 * cada persona, y las automatizaciones de todas la usan para leer el espacio (mensajes, hilos y menciones) y para escribir en
 * él con hilos y menciones.
 *
 * - Por la Google Chat API (chatApi.ts), con un cliente OAuth de Google Cloud de la empresa (por entorno o pegado por el admin):
 *   la cuenta autoriza una vez, Linky guarda su permiso (token de actualización) cifrado con la clave maestra y desde ahí lee
 *   y escribe sin navegador. Es lo que usa el servidor del área.
 * - Solo en el equipo de una persona y sin cliente OAuth: con el navegador de Linky (perfil propio y ventana para iniciar
 *   sesión), como antes.
 * - En la base, aparte del permiso cifrado, solo queda el espacio, la cuenta y quién la conectó. Si Google deja de aceptar el
 *   permiso, quien la conectó y los admins reciben un aviso una vez.
 * - Una operación a la vez; lo leído se reutiliza un minuto. Probar solo cuenta los mensajes: su contenido no sale por la API.
 */
import { createHash, randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { openSharedBrowser } from "../../../agent/lib/browser/shared.js";
import { hasGoogleSession } from "../../../agent/lib/chat/browser.js";
import { spaceBrowser, type SpaceMessage, type SpaceSend } from "../../../agent/lib/chat/space.js";
import { AreaChatSchemas, SPACE_URL, type AreaChatView } from "../../shared/areaChat.js";
import { isAdmin, leadsTeam } from "../../shared/roles.js";
import { expected } from "../errors.js";
import { parse } from "../http.js";
import type { Store, UserRow } from "../store/db.js";
import { ChatAccessLost, chatApi, spaceName, type ChatGrant, type OAuthClient } from "./chatApi.js";

const SETTING = "chat.area";
const CLIENT_SECRET = "cuenta-area.cliente";
const GRANT_SECRET = "cuenta-area.permiso";
/** Lo leído del espacio sirve para todas las automatizaciones durante este tiempo. */
const FRESH_MS = 60_000;
const READ_LIMIT = 80;
const OAUTH_MS = 10 * 60_000;
/** Adonde vuelve Google al autorizar (la interfaz lo toma y lo entrega al servidor). */
export const AREA_RETURN_PATH = "/cuenta-area";

/** Leer y escribir el espacio por el navegador (solo en el equipo de una persona). */
export type AreaDriver = {
  probe(url: string): Promise<{ cuenta: string | null; mensajes: number }>;
  read(url: string, limit: number): Promise<SpaceMessage[]>;
  send(url: string, m: { texto: string; hilo?: string; menciones?: string[] }): Promise<SpaceSend>;
  /** Ventana visible para iniciar sesión con la cuenta del área; termina cuando se cierra. */
  login(url: string): Promise<void>;
  /** Borra la sesión guardada. */
  forget(): Promise<void>;
};

type Stored = {
  /** api: «spaces/AAAA»; navegador: la dirección del espacio. Vacío: aún sin espacio. */
  enlace: string;
  espacio: string;
  correo: string | null;
  por: string | null;
  desde: number;
  probada: number | null;
  problema: string | null;
  /** Ya se avisó que Google dejó de aceptar el permiso (hasta que vuelva a funcionar). */
  avisada?: boolean;
};

/** El navegador de Linky en el equipo de una persona, con un perfil solo para la cuenta del área. */
export function browserDriver(dataDir: string): AreaDriver {
  const space = spaceBrowser(dataDir);
  return {
    probe: space.probe,
    read: space.read,
    send: space.send,
    async login(url) {
      const context = await openSharedBrowser({ headless: false, dataDir });
      const closed = new Promise<void>((resolve) => context.on("close", () => resolve()));
      const deadline = setTimeout(() => void context.close().catch(() => undefined), 15 * 60_000);
      try {
        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto((await hasGoogleSession(context)) ? url : `https://accounts.google.com/ServiceLogin?continue=${encodeURIComponent(url)}`);
        await closed;
      } finally {
        clearTimeout(deadline);
        await context.close().catch(() => undefined);
      }
    },
    forget: () => rm(dataDir, { recursive: true, force: true }),
  };
}

export type AreaChat = ReturnType<typeof createAreaChat>;

export function createAreaChat(deps: {
  store: Pick<Store, "platformSetting" | "setPlatformSetting" | "platformSecret" | "setPlatformSecret" | "audit" | "listUsers">;
  /** El navegador (solo en el equipo de una persona); null en el servidor. */
  driver: AreaDriver | null;
  ventana: boolean;
  /** Cliente OAuth que viene del entorno del servidor (manda sobre los demás). */
  envClient?: OAuthClient | null;
  /** El de «Continuar con Google»: se usa si no hay otro. */
  fallbackClient?: OAuthClient | null;
  /** Dominio de las cuentas de Google de la empresa (para elegir la cuenta). */
  domain?: string | null;
  fetch?: typeof fetch;
  now?: () => number;
  onChange?: (userId: string) => void;
  /** Avisa a esas personas (en Linky, con enlace a Conectores). */
  notify?: (to: string[], title: string, text: string) => Promise<void>;
  log?: { warn(o: unknown, msg: string): void };
}) {
  const now = deps.now ?? Date.now;
  const { store } = deps;
  let cache: { at: number; url: string; messages: SpaceMessage[] } | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const entering = new Set<string>();
  /** Autorizaciones en curso: una por persona (10 minutos). */
  const pending = new Map<string, { state: string; verifier: string; redirectUri: string; at: number }>();
  const inLine = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  };
  const secretJson = async <T>(name: string): Promise<T | null> => {
    const raw = await store.platformSecret(name).catch(() => null);
    try {
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  };
  const clientOf = async (): Promise<OAuthClient | null> => deps.envClient ?? (await secretJson<OAuthClient>(CLIENT_SECRET)) ?? deps.fallbackClient ?? null;
  const clientFrom = async (): Promise<AreaChatView["cliente"]["desde"]> => (deps.envClient ? "entorno" : (await secretJson<OAuthClient>(CLIENT_SECRET)) ? "panel" : deps.fallbackClient ? "google" : null);
  const grantOf = () => secretJson<ChatGrant>(GRANT_SECRET);
  const api = chatApi({
    fetch: deps.fetch,
    now,
    client: clientOf,
    grant: grantOf,
    people: async () => (await store.listUsers()).filter((u) => !u.disabledAt && u.email).map((u) => ({ nombre: u.name || u.email!, correo: u.email!.toLowerCase() })),
  });
  /** Por dónde: la API si hay cliente OAuth; si no, el navegador del equipo; si no, nada. */
  const mode = async (): Promise<AreaChatView["modo"]> => ((await clientOf()) ? "api" : deps.driver ? "navegador" : null);
  const reader = async (): Promise<Pick<AreaDriver, "probe" | "read" | "send"> | null> => ((await mode()) === "api" ? api : deps.driver);

  async function stored(): Promise<Stored | null> {
    const raw = await store.platformSetting(SETTING).catch(() => null);
    try {
      return raw ? (JSON.parse(raw) as Stored) : null;
    } catch {
      return null;
    }
  }
  const put = (s: Stored | null) => store.setPlatformSetting(SETTING, s ? JSON.stringify(s) : null);
  const note = async (patch: Partial<Stored>) => {
    const s = await stored();
    if (s) await put({ ...s, ...patch });
  };
  const words = (e: unknown) => (e instanceof Error ? e.message : "No se pudo abrir el espacio.").slice(0, 300);
  const lost = (e: unknown) => e instanceof ChatAccessLost || (e as Error | undefined)?.name === "ChatAccessLost";
  const can = (user: UserRow, what: string) => {
    if (!leadsTeam(user.role)) throw expected(`La cuenta del área la ${what} el admin o un líder.`, 403);
  };

  /** Google dejó de aceptar el permiso: se anota y se avisa una vez a quien la conectó y a los admins. */
  async function markLost(e: unknown) {
    const s = await stored();
    if (!s) return;
    await put({ ...s, problema: words(e), avisada: true });
    if (s.avisada) return;
    const admins = (await store.listUsers()).filter((u) => !u.disabledAt && isAdmin(u)).map((u) => u.id);
    const to = [...new Set([...(s.por ? [s.por] : []), ...admins])];
    await deps.notify?.(to, "La cuenta del área para Google Chat perdió su permiso", "Conéctala otra vez en Conectores › Google Chat (un admin o un líder). Mientras tanto, lo que lee el espacio no corre y se publica solo por el enlace del espacio.").catch(() => undefined);
  }

  async function view(user: UserRow, origin: string, nameOf: (id: string) => string | undefined = () => undefined): Promise<AreaChatView> {
    const [s, m, c, g] = await Promise.all([stored(), mode(), clientOf(), grantOf()]);
    return {
      modo: m,
      cliente: { listo: Boolean(c), desde: await clientFrom(), redireccion: `${origin}${AREA_RETURN_PATH}` },
      autorizada: m === "api" && g ? { correo: g.cuenta } : null,
      cuenta: s?.enlace ? { espacio: s.espacio, enlace: s.enlace, correo: s.correo, conectadaPor: s.por ? (nameOf(s.por) ?? null) : null, desde: s.desde, probada: s.probada, problema: s.problema, entrando: entering.size > 0 } : null,
      puede: leadsTeam(user.role),
      admin: isAdmin(user),
      ventana: m === "navegador" && deps.ventana,
    };
  }

  /** Lista para usarse: con espacio y, por la API, con el permiso de la cuenta. */
  async function ready(): Promise<{ enlace: string; espacio: string; correo: string | null } | null> {
    const [s, m] = await Promise.all([stored(), mode()]);
    if (!s?.enlace || !m) return null;
    if (m === "api" && (!(await grantOf()) || !s.enlace.startsWith("spaces/"))) return null;
    if (m === "navegador" && !SPACE_URL.test(s.enlace)) return null;
    return { enlace: s.enlace, espacio: s.espacio, correo: s.correo };
  }

  /** Los mensajes recientes del espacio (los mismos para todas las automatizaciones por un momento). */
  async function recent(): Promise<SpaceMessage[]> {
    const s = await ready();
    const r = await reader();
    if (!s || !r) throw expected("La cuenta del área para Google Chat no está conectada.", 409);
    if (cache && cache.url === s.enlace && now() - cache.at < FRESH_MS) return cache.messages;
    return inLine(async () => {
      if (cache && cache.url === s.enlace && now() - cache.at < FRESH_MS) return cache.messages;
      try {
        const messages = await r.read(s.enlace, READ_LIMIT);
        cache = { at: now(), url: s.enlace, messages };
        if ((await stored())?.problema) await note({ problema: null, avisada: false });
        return messages;
      } catch (e) {
        if (lost(e)) await markLost(e);
        else await note({ problema: words(e) });
        throw expected(`No se pudo leer el espacio con la cuenta del área: ${words(e)}`, 422);
      }
    });
  }

  /** Escribe con la cuenta del área: un mensaje nuevo o, con `hilo`, una respuesta en ese hilo. */
  async function send(m: { texto: string; hilo?: string; menciones?: string[] }): Promise<SpaceSend> {
    const s = await ready();
    const r = await reader();
    if (!s || !r) return { estado: "no_enviado", motivo: "La cuenta del área para Google Chat no está conectada." };
    return inLine(async () => {
      try {
        const out = await r.send(s.enlace, m);
        cache = null;
        return out;
      } catch (e) {
        if (lost(e)) {
          await markLost(e);
          return { estado: "no_enviado", motivo: words(e) };
        }
        // Si falló antes de escribir no hay duda; si no se sabe en qué punto, queda incierto.
        const msg = words(e);
        return /sesión|no se encontró el espacio|no es un espacio/i.test(msg) ? { estado: "no_enviado", motivo: msg } : { estado: "incierto", motivo: msg };
      }
    });
  }

  /** El espacio: por la API, «spaces/…» (o una dirección del espacio, que se convierte); por el navegador, su dirección. */
  async function save(user: UserRow, body: { enlace: string; nombre: string }) {
    can(user, "conecta");
    const m = await mode();
    if (!m) throw expected("Falta el cliente OAuth de Google Cloud: el admin lo configura aquí mismo o en el servidor.", 409);
    const enlace = m === "api" ? spaceName(body.enlace) : SPACE_URL.test(body.enlace) ? body.enlace : null;
    if (!enlace) throw expected(m === "api" ? "Elige el espacio de la lista o pega su dirección (chat.google.com/room/…)." : "Pega la dirección del espacio como se ve en el navegador.", 400);
    const before = await stored();
    const same = before?.enlace === enlace;
    await put({ ...(before ?? {}), enlace, espacio: body.nombre, correo: before?.correo ?? null, por: user.id, desde: same ? (before?.desde ?? now()) : now(), probada: same ? (before?.probada ?? null) : null, problema: null });
    cache = null;
    await store.audit(user.id, "connector.chat.area.save", same ? "editada" : "conectada");
  }

  /** Prueba: lee el espacio y cuenta los mensajes que ve (sin devolver su contenido). */
  async function test(user: UserRow): Promise<{ ok: boolean; correo: string | null; mensajes: number; problema: string | null }> {
    can(user, "prueba");
    const s = await stored();
    const r = await reader();
    if (!s?.enlace) throw expected("Primero elige el espacio.", 409);
    if (!r) throw expected("Falta el cliente OAuth de Google Cloud: el admin lo configura en este conector.", 409);
    const out = await inLine(() => r.probe(s.enlace)).then(
      (x) => ({ ok: true, correo: x.cuenta, mensajes: x.mensajes, problema: null }),
      async (e: unknown) => {
        if (lost(e)) await markLost(e);
        return { ok: false, correo: s.correo, mensajes: 0, problema: words(e) };
      },
    );
    const fresh = (await stored()) ?? s;
    await put({ ...fresh, correo: out.correo ?? fresh.correo, probada: now(), problema: out.problema, ...(out.ok ? { avisada: false } : {}) });
    await store.audit(user.id, "connector.chat.area.test", out.ok ? "ok" : "error");
    return out;
  }

  // ---- Chat API con OAuth
  /** El admin pega el cliente OAuth de Google Cloud (si no viene del entorno). Queda cifrado con la clave maestra. */
  async function setClient(user: UserRow, c: { id: string; secreto: string } | null) {
    if (!isAdmin(user)) throw expected("El cliente OAuth lo configura el admin.", 403);
    if (deps.envClient) throw expected("El cliente OAuth viene de la configuración del servidor: se cambia ahí.", 409);
    await store.setPlatformSecret(CLIENT_SECRET, c ? JSON.stringify({ id: c.id, secret: c.secreto }) : null);
    api.forget();
    await store.audit(user.id, "connector.chat.area.client", c ? "guardado" : "quitado");
  }

  /** Empieza la autorización: la dirección de Google, con PKCE y un estado de un solo uso. */
  async function start(user: UserRow, origin: string): Promise<{ url: string }> {
    can(user, "conecta");
    const c = await clientOf();
    if (!c) throw expected("Falta el cliente OAuth de Google Cloud: el admin lo configura en este conector.", 409);
    for (const [id, p] of pending) if (now() - p.at > OAUTH_MS) pending.delete(id);
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const redirectUri = `${origin}${AREA_RETURN_PATH}`;
    pending.set(user.id, { state, verifier, redirectUri, at: now() });
    return { url: api.authUrl(c, { redirectUri, state, challenge: createHash("sha256").update(verifier).digest("base64url"), domain: deps.domain }) };
  }

  /** Vuelve de Google: cambia el código por el permiso y lo guarda cifrado. */
  async function finish(user: UserRow, code: string, state: string): Promise<{ correo: string | null }> {
    can(user, "conecta");
    const p = pending.get(user.id);
    pending.delete(user.id);
    if (!p || now() - p.at > OAUTH_MS || p.state.length !== state.length || p.state !== state) throw expected("La autorización venció o no es de esta sesión: pulsa «Conectar la cuenta del área» otra vez.", 409);
    const c = await clientOf();
    if (!c) throw expected("Falta el cliente OAuth de Google Cloud.", 409);
    let g: ChatGrant;
    try {
      g = await api.exchange(c, code, p.verifier, p.redirectUri);
    } catch (e) {
      await store.audit(user.id, "connector.chat.area.oauth", "rechazada");
      throw expected(words(e), 422);
    }
    const before = await grantOf();
    if (before && before.refresh !== g.refresh) await api.revoke(before.refresh);
    await store.setPlatformSecret(GRANT_SECRET, JSON.stringify(g));
    const s = await stored();
    await put({ enlace: s?.enlace ?? "", espacio: s?.espacio ?? "", correo: g.cuenta, por: user.id, desde: s?.desde ?? now(), probada: null, problema: null, avisada: false });
    cache = null;
    await store.audit(user.id, "connector.chat.area.oauth", "ok");
    deps.onChange?.(user.id);
    return { correo: g.cuenta };
  }

  /** Los espacios de la cuenta, para elegir. */
  async function spaces(user: UserRow) {
    can(user, "conecta");
    if ((await mode()) !== "api" || !(await grantOf())) throw expected("Primero conecta la cuenta del área con Google.", 409);
    return inLine(() => api.spaces()).catch(async (e: unknown) => {
      if (lost(e)) await markLost(e);
      throw expected(words(e), 422);
    });
  }

  /** Abre la ventana para iniciar sesión (modo navegador, solo en el equipo de la persona); al cerrarla, se prueba. */
  async function login(user: UserRow): Promise<void> {
    can(user, "conecta");
    const s = await stored();
    if (!s?.enlace) throw expected("Primero pega la dirección del espacio.", 409);
    if ((await mode()) !== "navegador" || !deps.driver || !deps.ventana) throw expected("Este Linky no inicia sesión con ventana: conecta la cuenta del área con Google.", 409);
    if (entering.size) throw expected("La ventana para iniciar sesión ya está abierta.", 409);
    entering.add(user.id);
    void inLine(() => deps.driver!.login(s.enlace))
      .then(() => test(user))
      .catch((e: unknown) => deps.log?.warn({ err: words(e) }, "no se pudo iniciar sesión con la cuenta del área"))
      .finally(() => {
        entering.delete(user.id);
        deps.onChange?.(user.id);
      });
  }

  /** Deja de usarla: quita el permiso en Google y lo borra; con el navegador, borra su perfil. El cliente OAuth se queda. */
  async function remove(user: UserRow): Promise<void> {
    can(user, "desconecta");
    const g = await grantOf();
    if (g) await api.revoke(g.refresh);
    await store.setPlatformSecret(GRANT_SECRET, null);
    await put(null);
    cache = null;
    await inLine(() => deps.driver?.forget() ?? Promise.resolve()).catch(() => undefined);
    await store.audit(user.id, "connector.chat.area.disconnect", "ok");
  }

  function register(app: FastifyInstance, ctx: { nameOf: () => Promise<(id: string) => string | undefined>; originOf: (req: FastifyRequest) => string }) {
    const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
    const current = async (req: FastifyRequest) => view(req.user!, ctx.originOf(req), await ctx.nameOf());
    app.get("/api/connectors/chat/area", limited(60), current);
    app.put("/api/connectors/chat/area", limited(10), async (req, reply) => {
      const body = parse(AreaChatSchemas.account, req.body, reply);
      if (!body) return;
      await save(req.user!, body);
      return current(req);
    });
    app.put("/api/connectors/chat/area/cliente", limited(10), async (req, reply) => {
      const body = parse(AreaChatSchemas.client, req.body, reply);
      if (!body) return;
      await setClient(req.user!, body);
      return current(req);
    });
    app.delete("/api/connectors/chat/area/cliente", limited(10), async (req) => {
      await setClient(req.user!, null);
      return current(req);
    });
    app.post("/api/connectors/chat/area/oauth/start", limited(10), async (req) => start(req.user!, ctx.originOf(req)));
    app.post("/api/connectors/chat/area/oauth/finish", limited(10), async (req, reply) => {
      const body = parse(AreaChatSchemas.finish, req.body, reply);
      return body ? finish(req.user!, body.code, body.state) : undefined;
    });
    app.get("/api/connectors/chat/area/espacios", limited(20), async (req) => ({ espacios: await spaces(req.user!) }));
    app.post("/api/connectors/chat/area/test", limited(6), async (req) => test(req.user!));
    app.post("/api/connectors/chat/area/login", limited(6), async (req) => {
      await login(req.user!);
      return current(req);
    });
    app.delete("/api/connectors/chat/area", limited(10), async (req) => {
      await remove(req.user!);
      return current(req);
    });
  }

  return { view, ready, recent, send, save, test, setClient, start, finish, spaces, login, remove, register };
}
