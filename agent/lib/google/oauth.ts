/**
 * Cuenta de Google conectada con «Continuar con Google» (OAuth con PKCE): Calendar y Gmail en solo lectura, sin navegador
 * en el servidor. El permiso de la persona (refresh token) vive en su almacén de secretos; el de acceso dura una hora y
 * solo está en memoria. La aplicación de Google (id y secreto) la pone quien despliega: sin ella, esto queda apagado.
 */
import type { SecretStore } from "../security/secretStore.js";

export const GOOGLE_SECRET = { service: "linky-google-oauth", account: "token" } as const;
/** Entrada del almacén: la de la cuenta principal o, con `extra`, la de esa cuenta adicional. */
const entryOf = (extra?: string) => (extra ? `${GOOGLE_SECRET.account}:${extra}` : GOOGLE_SECRET.account);
/** Código de un solo uso que deja Google al aceptar (JSON), para `google connect`; se borra del entorno al leerlo. */
export const GOOGLE_CODE_INPUT_ENV = "LINKY_GOOGLE_CODE_INPUT";
export const GOOGLE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/calendar.events.readonly", "https://www.googleapis.com/auth/gmail.readonly"];
const NEEDED: Array<[scope: string, name: string]> = [
  ["https://www.googleapis.com/auth/calendar.events.readonly", "Calendar"],
  ["https://www.googleapis.com/auth/gmail.readonly", "Gmail"],
];
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export type GoogleClient = { id: string; secret: string };
export type GoogleAccount = { refreshToken: string; email: string; savedAt: string };
type TokenReply = { access_token?: string; refresh_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string };

/** `vencida`: la persona quitó el permiso o venció. `sin_respuesta`: Google no contestó; el permiso sigue guardado. */
export class GoogleAuthError extends Error {
  constructor(readonly kind: "vencida" | "sin_respuesta", message: string) {
    super(message);
    this.name = "GoogleAuthError";
  }
}

export function googleClient(env: NodeJS.ProcessEnv = process.env): GoogleClient | null {
  const id = env.LINKY_GOOGLE_CLIENT_ID?.trim(), secret = env.LINKY_GOOGLE_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

async function tokenRequest(body: Record<string, string>, doFetch: typeof fetch): Promise<TokenReply> {
  let res: Response;
  try {
    res = await doFetch(TOKEN_URL, { method: "POST", body: new URLSearchParams(body), redirect: "error", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new GoogleAuthError("sin_respuesta", "Google no respondió. Intenta de nuevo en un momento.");
  }
  const reply = (await res.json().catch(() => ({}))) as TokenReply;
  if (res.ok) return reply;
  if (res.status >= 500 || res.status === 429) throw new GoogleAuthError("sin_respuesta", `Google no respondió (HTTP ${res.status}). Intenta de nuevo en un momento.`);
  if (reply.error === "invalid_grant") throw new GoogleAuthError("vencida", "Tu permiso de Google venció o lo quitaste: vuelve a conectar tu cuenta.");
  // Nunca se repite lo que mandamos; el código del error basta para quien administra.
  throw new GoogleAuthError("vencida", `Google rechazó la conexión (${/^[a-z_]{3,40}$/.test(reply.error ?? "") ? reply.error : `HTTP ${res.status}`}). Avisa a quien administra Linky.`);
}

/** Correo del id_token. Llega directo de Google por TLS, así que no hace falta verificar su firma. */
function emailOf(idToken: string | undefined): string {
  try {
    const p = JSON.parse(Buffer.from((idToken ?? "").split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: string; email_verified?: boolean };
    return p.email && p.email_verified !== false ? p.email.toLowerCase() : "";
  } catch {
    return "";
  }
}

/** Cambia el código por el permiso, comprueba que dio los dos accesos y (si aplica) que es una cuenta de la empresa. */
export async function connectGoogle(
  input: { code: string; verifier: string; redirectUri: string },
  client: GoogleClient,
  opts: { domain?: string; fetchImpl?: typeof fetch } = {},
): Promise<GoogleAccount> {
  const r = await tokenRequest({ grant_type: "authorization_code", code: input.code, code_verifier: input.verifier, redirect_uri: input.redirectUri, client_id: client.id, client_secret: client.secret }, opts.fetchImpl ?? fetch);
  const granted = new Set((r.scope ?? "").split(/\s+/));
  const missing = NEEDED.filter(([s]) => !granted.has(s)).map(([, name]) => name);
  if (missing.length) throw new GoogleAuthError("vencida", `Falta el permiso para leer ${missing.join(" y ")}: vuelve a intentarlo y deja marcadas todas las casillas.`);
  const email = emailOf(r.id_token);
  if (!email) throw new GoogleAuthError("vencida", "Google no dijo con qué cuenta entraste. Intenta de nuevo.");
  if (opts.domain && !email.endsWith(`@${opts.domain.toLowerCase()}`)) throw new GoogleAuthError("vencida", `Entra con tu cuenta de ${opts.domain}, no con ${email}.`);
  if (!r.refresh_token) throw new GoogleAuthError("vencida", "Google no dejó un permiso duradero. Intenta de nuevo.");
  return { refreshToken: r.refresh_token, email, savedAt: new Date().toISOString() };
}

export const saveGoogleAccount = (store: SecretStore, a: GoogleAccount, extra?: string) => store.set(GOOGLE_SECRET.service, entryOf(extra), JSON.stringify(a));

export async function loadGoogleAccount(store: SecretStore, extra?: string): Promise<GoogleAccount | null> {
  const raw = await store.get(GOOGLE_SECRET.service, entryOf(extra));
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as GoogleAccount;
    return a.refreshToken && a.email ? a : null;
  } catch {
    return null;
  }
}

/** Lo borra de aquí sin quitar el permiso en Google. */
export const deleteGoogleAccount = async (store: SecretStore, extra?: string) => store.delete?.(GOOGLE_SECRET.service, entryOf(extra));

/** Quita el permiso en Google y lo borra de aquí. Si Google no responde, igual se borra: Linky ya no puede usarlo. */
export async function disconnectGoogle(store: SecretStore, doFetch: typeof fetch = fetch, extra?: string): Promise<{ revoked: boolean }> {
  const a = await loadGoogleAccount(store, extra);
  const revoked = a
    ? await doFetch(REVOKE_URL, { method: "POST", body: new URLSearchParams({ token: a.refreshToken }), redirect: "error", signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false)
    : true;
  await deleteGoogleAccount(store, extra);
  return { revoked };
}

/** Permiso de acceso vigente; uno por proceso (cada comando dura mucho menos que la hora que vale). */
const tokens = new Map<string, Promise<string>>();
export function googleAccessToken(a: GoogleAccount, client: GoogleClient, doFetch: typeof fetch = fetch): Promise<string> {
  const known = doFetch === fetch ? tokens.get(a.refreshToken) : undefined;
  if (known) return known;
  const p = tokenRequest({ grant_type: "refresh_token", refresh_token: a.refreshToken, client_id: client.id, client_secret: client.secret }, doFetch).then((r) => {
    if (!r.access_token) throw new GoogleAuthError("sin_respuesta", "Google no respondió como se esperaba. Intenta de nuevo.");
    return r.access_token;
  });
  if (doFetch === fetch) {
    tokens.set(a.refreshToken, p);
    p.catch(() => tokens.delete(a.refreshToken));
  }
  return p;
}
