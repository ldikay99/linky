/**
 * La cuenta del área para Google Chat (shared/areaChat.ts): la conecta el admin o un líder en Conectores, aparte de la cuenta de
 * cada persona, y las automatizaciones de todas la usan para leer el espacio (mensajes, hilos y menciones) y para escribir en
 * él con hilos y menciones. Sin proyecto de Google Cloud: es la sesión de su navegador, en un perfil propio del servidor.
 *
 * - Lo que se guarda en la base es solo el espacio, la cuenta que se vio y quién la conectó; la sesión queda en el perfil del
 *   navegador (cookies cifradas por el sistema). Desconectar borra el perfil.
 * - Un solo navegador a la vez para esa cuenta: las lecturas y los envíos van en fila. Lo leído se reutiliza unos segundos
 *   para todas las automatizaciones.
 * - Probar la conexión solo cuenta los mensajes que se alcanzan a ver: el contenido del espacio no sale por la API.
 */
import { rm } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { openSharedBrowser } from "../../../agent/lib/browser/shared.js";
import { hasGoogleSession } from "../../../agent/lib/chat/browser.js";
import { spaceBrowser, type SpaceMessage, type SpaceSend } from "../../../agent/lib/chat/space.js";
import { AreaChatSchemas, type AreaChatView } from "../../shared/areaChat.js";
import { leadsTeam } from "../../shared/roles.js";
import { expected } from "../errors.js";
import { parse } from "../http.js";
import type { Store, UserRow } from "../store/db.js";

const SETTING = "chat.area";
/** Lo leído del espacio sirve para todas las automatizaciones durante este tiempo. */
const FRESH_MS = 60_000;
const READ_LIMIT = 80;

export type AreaDriver = {
  probe(url: string): Promise<{ cuenta: string | null; mensajes: number }>;
  read(url: string, limit: number): Promise<SpaceMessage[]>;
  send(url: string, m: { texto: string; hilo?: string; menciones?: string[] }): Promise<SpaceSend>;
  /** Ventana visible para iniciar sesión con la cuenta del área; termina cuando se cierra. */
  login(url: string): Promise<void>;
  /** Borra la sesión guardada. */
  forget(): Promise<void>;
};

type Stored = { enlace: string; espacio: string; correo: string | null; por: string | null; desde: number; probada: number | null; problema: string | null };

/** El navegador del servidor con un perfil solo para la cuenta del área. */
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

export function createAreaChat(deps: { store: Pick<Store, "platformSetting" | "setPlatformSetting" | "audit">; driver: AreaDriver | null; ventana: boolean; now?: () => number; onChange?: (userId: string) => void; log?: { warn(o: unknown, msg: string): void } }) {
  const now = deps.now ?? Date.now;
  let cache: { at: number; url: string; messages: SpaceMessage[] } | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const entering = new Set<string>();
  /** De a una operación con el navegador de la cuenta. */
  const inLine = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  };

  async function stored(): Promise<Stored | null> {
    const raw = await deps.store.platformSetting(SETTING).catch(() => null);
    try {
      return raw ? (JSON.parse(raw) as Stored) : null;
    } catch {
      return null;
    }
  }
  const put = (s: Stored | null) => deps.store.setPlatformSetting(SETTING, s ? JSON.stringify(s) : null);
  const note = async (patch: Partial<Stored>) => {
    const s = await stored();
    if (s) await put({ ...s, ...patch });
  };
  const words = (e: unknown) => (e instanceof Error ? e.message : "No se pudo abrir el espacio.").slice(0, 300);

  async function view(user: UserRow, nameOf: (id: string) => string | undefined = () => undefined): Promise<AreaChatView> {
    const s = await stored();
    return {
      cuenta: s ? { espacio: s.espacio, enlace: s.enlace, correo: s.correo, conectadaPor: s.por ? (nameOf(s.por) ?? null) : null, desde: s.desde, probada: s.probada, problema: s.problema, entrando: entering.size > 0 } : null,
      puede: leadsTeam(user.role),
      navegador: Boolean(deps.driver),
      ventana: Boolean(deps.driver) && deps.ventana,
    };
  }

  /** Lista para usarse: conectada, en un Linky que puede abrir su navegador. */
  async function ready(): Promise<{ enlace: string; espacio: string; correo: string | null } | null> {
    const s = await stored();
    return s && deps.driver ? { enlace: s.enlace, espacio: s.espacio, correo: s.correo } : null;
  }

  /** Los mensajes recientes del espacio (los mismos para todas las automatizaciones por un momento). */
  async function recent(): Promise<SpaceMessage[]> {
    const s = await ready();
    if (!s) throw expected("La cuenta del área para Google Chat no está conectada.", 409);
    if (cache && cache.url === s.enlace && now() - cache.at < FRESH_MS) return cache.messages;
    return inLine(async () => {
      if (cache && cache.url === s.enlace && now() - cache.at < FRESH_MS) return cache.messages;
      try {
        const messages = await deps.driver!.read(s.enlace, READ_LIMIT);
        cache = { at: now(), url: s.enlace, messages };
        if ((await stored())?.problema) await note({ problema: null });
        return messages;
      } catch (e) {
        await note({ problema: words(e) });
        throw expected(`No se pudo leer el espacio con la cuenta del área: ${words(e)}`, 422);
      }
    });
  }

  /** Escribe con la cuenta del área: un mensaje nuevo o, con `hilo`, una respuesta en ese hilo. */
  async function send(m: { texto: string; hilo?: string; menciones?: string[] }): Promise<SpaceSend> {
    const s = await ready();
    if (!s) return { estado: "no_enviado", motivo: "La cuenta del área para Google Chat no está conectada." };
    return inLine(async () => {
      try {
        const r = await deps.driver!.send(s.enlace, m);
        cache = null;
        return r;
      } catch (e) {
        // Si falló antes de escribir no hay duda; si no se sabe en qué punto, queda incierto.
        const msg = words(e);
        return /sesión|no se encontró el espacio|no es un espacio/i.test(msg) ? { estado: "no_enviado", motivo: msg } : { estado: "incierto", motivo: msg };
      }
    });
  }

  async function save(user: UserRow, body: { enlace: string; nombre: string }) {
    if (!leadsTeam(user.role)) throw expected("La cuenta del área la conecta el admin o un líder.", 403);
    const before = await stored();
    const same = before?.enlace === body.enlace;
    await put({ enlace: body.enlace, espacio: body.nombre, correo: same ? (before?.correo ?? null) : null, por: user.id, desde: same ? (before?.desde ?? now()) : now(), probada: same ? (before?.probada ?? null) : null, problema: null });
    cache = null;
    await deps.store.audit(user.id, "connector.chat.area.save", same ? "editada" : "conectada");
  }

  /** Prueba: abre el espacio con la sesión de la cuenta y cuenta los mensajes que ve (sin devolver su contenido). */
  async function test(user: UserRow): Promise<{ ok: boolean; correo: string | null; mensajes: number; problema: string | null }> {
    if (!leadsTeam(user.role)) throw expected("La cuenta del área la prueba el admin o un líder.", 403);
    const s = await stored();
    if (!s) throw expected("Primero conecta la cuenta del área.", 409);
    if (!deps.driver) throw expected("Este Linky no abre navegadores: la cuenta del área se usa en un Linky con Chrome o Edge.", 409);
    const r = await inLine(() => deps.driver!.probe(s.enlace)).then(
      (x) => ({ ok: true, correo: x.cuenta, mensajes: x.mensajes, problema: null }),
      (e: unknown) => ({ ok: false, correo: s.correo, mensajes: 0, problema: words(e) }),
    );
    await note({ correo: r.correo, probada: now(), problema: r.problema });
    await deps.store.audit(user.id, "connector.chat.area.test", r.ok ? "ok" : "error");
    return r;
  }

  /** Abre la ventana para iniciar sesión con la cuenta del área (solo en el equipo de la persona); al cerrarla, se prueba. */
  async function login(user: UserRow): Promise<void> {
    if (!leadsTeam(user.role)) throw expected("La cuenta del área la conecta el admin o un líder.", 403);
    const s = await stored();
    if (!s) throw expected("Primero pega la dirección del espacio.", 409);
    if (!deps.driver || !deps.ventana) throw expected("Este Linky no puede abrir una ventana para iniciar sesión: hazlo desde el Linky de tu equipo.", 409);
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

  async function remove(user: UserRow): Promise<void> {
    if (!leadsTeam(user.role)) throw expected("La cuenta del área la desconecta el admin o un líder.", 403);
    await put(null);
    cache = null;
    await inLine(() => deps.driver?.forget() ?? Promise.resolve()).catch(() => undefined);
    await deps.store.audit(user.id, "connector.chat.area.disconnect", "ok");
  }

  function register(app: FastifyInstance, nameOf: () => Promise<(id: string) => string | undefined>) {
    const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
    app.get("/api/connectors/chat/area", limited(60), async (req) => view(req.user!, await nameOf()));
    app.put("/api/connectors/chat/area", limited(10), async (req, reply) => {
      const body = parse(AreaChatSchemas.account, req.body, reply);
      if (!body) return;
      await save(req.user!, body);
      return view(req.user!, await nameOf());
    });
    app.post("/api/connectors/chat/area/test", limited(6), async (req) => test(req.user!));
    app.post("/api/connectors/chat/area/login", limited(6), async (req) => {
      await login(req.user!);
      return view(req.user!, await nameOf());
    });
    app.delete("/api/connectors/chat/area", limited(10), async (req) => {
      await remove(req.user!);
      return view(req.user!, await nameOf());
    });
  }

  return { view, ready, recent, send, save, test, login, remove, register };
}
