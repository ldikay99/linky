/**
 * Google Chat API con OAuth de usuario para la cuenta del área: lee los mensajes de un espacio con su hilo, su autor y sus
 * menciones, y escribe un mensaje o una respuesta en un hilo con menciones de verdad. Sin navegador: sirve en el servidor.
 *
 * - Permisos mínimos (`CHAT_SCOPES`): leer mensajes, crear mensajes, ver los espacios y sus miembros, y el correo de la cuenta.
 * - El token de acceso vive en memoria y se renueva con el de actualización (guardado cifrado por quien llama). Si Google lo
 *   revocó (`invalid_grant`), lanza `ChatAccessLost`: hay que conectar la cuenta otra vez.
 * - Quién es quién: Chat da ids (`users/123`), no correos. Se resuelven los de las personas de Linky con su correo
 *   (`spaces/…/members/users/{correo}`) y se guardan en memoria unas horas.
 */
import type { SpaceMessage, SpaceSend } from "../../../agent/lib/chat/space.js";

export const CHAT_SCOPES = [
  "https://www.googleapis.com/auth/chat.messages.readonly",
  "https://www.googleapis.com/auth/chat.messages.create",
  "https://www.googleapis.com/auth/chat.spaces.readonly",
  "https://www.googleapis.com/auth/chat.memberships.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
  "openid",
];
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const API = "https://chat.googleapis.com/v1";
const TIMEOUT_MS = 20_000;
/** Cada cuánto se vuelven a resolver los ids de las personas. */
const PEOPLE_MS = 6 * 60 * 60_000;
const MAX_ROOTS = 10;

export type OAuthClient = { id: string; secret: string };
export type ChatGrant = { refresh: string; cuenta: string | null; scopes: string[] };

/** Google ya no acepta el permiso (lo revocaron, cambió la contraseña o lleva meses sin usarse). */
export class ChatAccessLost extends Error {
  constructor(message = "Google ya no acepta el permiso de la cuenta del área: conéctala otra vez en Conectores › Google Chat.") {
    super(message);
    this.name = "ChatAccessLost";
  }
}

/** Un espacio («spaces/AAAA») a partir de lo que se pegue: el id, chat.google.com/room/AAAA o Chat dentro de Gmail. */
export function spaceName(v: string): string | null {
  const s = v.trim();
  const m = /^spaces\/([\w-]{4,80})$/.exec(s) ?? /^https:\/\/chat\.google\.com\/(?:u\/\d+\/)?(?:app\/)?(?:chat|room)\/([\w-]{4,80})/.exec(s) ?? /^https:\/\/mail\.google\.com\/(?:chat|mail)\/u\/\d+\/[^#\s]*#chat\/space\/([\w-]{4,80})/.exec(s);
  return m ? `spaces/${m[1]}` : null;
}

type ApiMessage = {
  name: string;
  text?: string;
  thread?: { name?: string };
  threadReply?: boolean;
  sender?: { name?: string; displayName?: string; type?: string };
  annotations?: Array<{ type?: string; userMention?: { user?: { name?: string; displayName?: string } } }>;
};

export function chatApi(deps: { fetch?: typeof fetch; client: () => Promise<OAuthClient | null>; grant: () => Promise<ChatGrant | null>; people: () => Promise<Array<{ nombre: string; correo: string }>>; now?: () => number }) {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  let access: { token: string; until: number; refresh: string } | null = null;
  /** id de Chat (users/123) → persona de Linky, y correo → id; por espacio. */
  let known: { space: string; at: number; byId: Map<string, { nombre: string; correo: string }>; byMail: Map<string, string> } | null = null;

  const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString(), signal: AbortSignal.timeout(TIMEOUT_MS) });

  /** La dirección de autorización (una vez, con PKCE). */
  function authUrl(c: OAuthClient, o: { redirectUri: string; state: string; challenge: string; hint?: string; domain?: string | null }) {
    const q = new URLSearchParams({ client_id: c.id, redirect_uri: o.redirectUri, response_type: "code", scope: CHAT_SCOPES.join(" "), state: o.state, code_challenge: o.challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent select_account", include_granted_scopes: "true", ...(o.hint ? { login_hint: o.hint } : {}), ...(o.domain ? { hd: o.domain } : {}) });
    return `${AUTH_URL}?${q}`;
  }

  /** Cambia el código por el permiso: el token de actualización, los permisos concedidos y el correo de la cuenta. */
  async function exchange(c: OAuthClient, code: string, verifier: string, redirectUri: string): Promise<ChatGrant> {
    const r = await doFetch(TOKEN_URL, form({ client_id: c.id, client_secret: c.secret, code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: "authorization_code" }));
    const j = (await r.json().catch(() => ({}))) as { refresh_token?: string; access_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string };
    if (!r.ok || !j.access_token) throw new Error(j.error === "redirect_uri_mismatch" ? "Google no reconoce la dirección de regreso: regístrala tal cual en el cliente OAuth." : j.error === "invalid_client" ? "Google no reconoce el cliente OAuth: revisa el ID y el secreto." : "Google no aceptó el código: vuelve a conectar la cuenta.");
    if (!j.refresh_token) throw new Error("Google no entregó un permiso que dure: quita el acceso de Linky en myaccount.google.com/permissions con la cuenta del área y conéctala otra vez.");
    const scopes = (j.scope ?? "").split(/\s+/).filter(Boolean);
    const missing = CHAT_SCOPES.filter((s) => s.startsWith("https://www.googleapis.com/auth/chat.") && !scopes.includes(s));
    if (missing.length) throw new Error(`Falta conceder permisos de Google Chat (${missing.map((s) => s.split("/").pop()).join(", ")}): conecta otra vez y marca todas las casillas.`);
    const info = (await doFetch(USERINFO_URL, { headers: { authorization: `Bearer ${j.access_token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) }).then((x) => x.json(), () => ({}))) as { email?: string };
    access = { token: j.access_token, until: now() + Math.max(60, (j.expires_in ?? 3600) - 120) * 1000, refresh: j.refresh_token };
    return { refresh: j.refresh_token, cuenta: info.email?.toLowerCase() ?? null, scopes };
  }

  async function token(): Promise<string> {
    const g = await deps.grant();
    const c = await deps.client();
    if (!g || !c) throw new ChatAccessLost("La cuenta del área no está conectada a Google Chat.");
    if (access && access.refresh === g.refresh && access.until > now()) return access.token;
    const r = await doFetch(TOKEN_URL, form({ client_id: c.id, client_secret: c.secret, refresh_token: g.refresh, grant_type: "refresh_token" })).catch(() => null);
    if (!r) throw new Error("Google no respondió al renovar el permiso de la cuenta del área.");
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (j.error === "invalid_grant" || j.error === "unauthorized_client") throw new ChatAccessLost();
    if (!r.ok || !j.access_token) throw new Error(`Google no renovó el permiso de la cuenta del área (${r.status}).`);
    access = { token: j.access_token, until: now() + Math.max(60, (j.expires_in ?? 3600) - 120) * 1000, refresh: g.refresh };
    return access.token;
  }

  /** Una llamada a la API; un 401 renueva el token una vez. */
  async function call<T>(method: "GET" | "POST", path: string, query: Record<string, string> = {}, body?: unknown, again = true): Promise<{ status: number; json: T | null }> {
    const q = new URLSearchParams(query).toString();
    const r = await doFetch(`${API}/${path}${q ? `?${q}` : ""}`, { method, headers: { authorization: `Bearer ${await token()}`, ...(body ? { "content-type": "application/json; charset=UTF-8" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (r.status === 401 && again) {
      access = null;
      return call(method, path, query, body, false);
    }
    return { status: r.status, json: (await r.json().catch(() => null)) as T | null };
  }
  const fail = (what: string, status: number) =>
    new Error(status === 403 ? `La cuenta del área no tiene acceso a ${what}: debe ser miembro del espacio y la Chat API debe estar habilitada.` : status === 404 ? `No existe ${what} o la cuenta del área no está en él.` : `Google Chat respondió ${status} al leer ${what}.`);

  /** Los espacios (no los chats directos) donde está la cuenta del área. */
  async function spaces(): Promise<Array<{ name: string; nombre: string }>> {
    const out: Array<{ name: string; nombre: string }> = [];
    let page = "";
    for (let i = 0; i < 5; i++) {
      const r = await call<{ spaces?: Array<{ name: string; displayName?: string; spaceType?: string }>; nextPageToken?: string }>("GET", "spaces", { pageSize: "200", filter: 'spaceType = "SPACE"', ...(page ? { pageToken: page } : {}) });
      if (r.status !== 200) throw fail("sus espacios", r.status);
      for (const s of r.json?.spaces ?? []) out.push({ name: s.name, nombre: s.displayName || s.name });
      page = r.json?.nextPageToken ?? "";
      if (!page) break;
    }
    return out.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  }

  /** Los ids de Chat de las personas de Linky en ese espacio (por su correo). */
  async function directory(space: string, force = false) {
    if (known && known.space === space && !force && now() - known.at < PEOPLE_MS) return known;
    const byId = new Map<string, { nombre: string; correo: string }>();
    const byMail = new Map<string, string>();
    for (const p of (await deps.people()).slice(0, 300)) {
      const r = await call<{ member?: { name?: string } }>("GET", `${space}/members/users/${encodeURIComponent(p.correo)}`).catch(() => null);
      const id = r?.status === 200 ? r.json?.member?.name : undefined;
      if (!id) continue;
      byId.set(id, p);
      byMail.set(p.correo.toLowerCase(), id);
    }
    known = { space, at: now(), byId, byMail };
    return known;
  }

  /** Un mensaje de la API como lo usan las automatizaciones. */
  const toMessage = (m: ApiMessage, d: NonNullable<typeof known>): SpaceMessage => {
    const id = m.sender?.name ?? "";
    const p = d.byId.get(id);
    return {
      id: m.name,
      hilo: m.thread?.name ?? m.name,
      autor: p ? { nombre: p.nombre, correo: p.correo } : { nombre: m.sender?.displayName || "Alguien del espacio" },
      texto: m.text ?? "",
      menciones: (m.annotations ?? [])
        .filter((a) => a.type === "USER_MENTION" && a.userMention?.user?.name)
        .map((a) => {
          const who = d.byId.get(a.userMention!.user!.name!);
          return who ? { nombre: who.nombre, correo: who.correo } : { nombre: a.userMention!.user!.displayName || "Alguien" };
        }),
      respuesta: Boolean(m.threadReply),
    };
  };

  /** Los últimos mensajes, del más antiguo al más nuevo, con el primero de cada hilo que tenga respuestas (aunque sea viejo). */
  async function read(space: string, limit: number): Promise<SpaceMessage[]> {
    const r = await call<{ messages?: ApiMessage[] }>("GET", `${space}/messages`, { pageSize: String(Math.min(limit, 1000)), orderBy: "createTime desc" });
    if (r.status !== 200) throw fail("el espacio", r.status);
    const list = [...(r.json?.messages ?? [])].reverse();
    const d = await directory(space);
    if (list.some((m) => m.sender?.name && !d.byId.has(m.sender.name) && m.sender.type !== "BOT") && now() - d.at > 10 * 60_000) await directory(space, true);
    const roots = new Map<string, ApiMessage>();
    const threads = [...new Set(list.filter((m) => m.threadReply && m.thread?.name && !list.some((x) => x.thread?.name === m.thread!.name && !x.threadReply)).map((m) => m.thread!.name!))].slice(0, MAX_ROOTS);
    for (const t of threads) {
      const x = await call<{ messages?: ApiMessage[] }>("GET", `${space}/messages`, { pageSize: "1", orderBy: "createTime asc", filter: `thread.name = ${t}` }).catch(() => null);
      const first = x?.json?.messages?.[0];
      if (first) roots.set(t, { ...first, threadReply: false });
    }
    const dir = known!;
    return [...roots.values(), ...list].map((m) => toMessage(m, dir));
  }

  /** Escribe; «@Nombre» de cada persona conocida pasa a ser una mención de verdad (`<users/…>`). */
  async function send(space: string, m: { texto: string; hilo?: string; menciones?: string[] }): Promise<SpaceSend> {
    let text = m.texto;
    if (m.menciones?.length) {
      const d = await directory(space);
      for (const name of [...new Set(m.menciones)].sort((a, b) => b.length - a.length)) {
        const p = [...d.byId.entries()].find(([, x]) => x.nombre.toLowerCase() === name.toLowerCase());
        if (p) text = text.split(`@${name}`).join(`<${p[0]}>`);
      }
    }
    try {
      const r = await call<{ name?: string }>("POST", `${space}/messages`, m.hilo ? { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" } : {}, { text, ...(m.hilo ? { thread: { name: m.hilo } } : {}) });
      if (r.status === 200 && r.json?.name) return { estado: "enviado" };
      if (r.status >= 500 || r.status === 429) return { estado: r.status === 429 ? "no_enviado" : "incierto", motivo: r.status === 429 ? "Google Chat recibió demasiados mensajes seguidos: intenta en un minuto." : `Google Chat respondió ${r.status}.` };
      return { estado: "no_enviado", motivo: fail("el espacio", r.status).message };
    } catch (e) {
      if (e instanceof ChatAccessLost) throw e;
      return { estado: "incierto", motivo: "Google Chat no respondió." };
    }
  }

  async function probe(space: string): Promise<{ cuenta: string | null; mensajes: number }> {
    const msgs = await read(space, 50);
    return { cuenta: (await deps.grant())?.cuenta ?? null, mensajes: msgs.length };
  }

  /** Quita el permiso en Google (si se puede) y olvida el token. */
  async function revoke(refresh: string) {
    access = null;
    known = null;
    await doFetch(REVOKE_URL, form({ token: refresh })).catch(() => undefined);
  }

  return { authUrl, exchange, spaces, read, send, probe, revoke, forget: () => ((access = null), (known = null)) };
}
