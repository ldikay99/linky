/**
 * GitHub como evidencia de desarrollo, solo lectura: los commits y PR de la persona en cualquier repo (suyo, de otros o de una
 * organización), con cualquiera de sus cuentas (de empresa o personal) y con GitHub Enterprise si hace falta.
 * - Cada cuenta guarda su token en el almacén de secretos (llavero o bóveda cifrada); aquí solo va lo que no es secreto.
 * - El trabajo se busca por el login y por los correos de la persona (los verificados de cada cuenta y los que ella agregue),
 *   no por repo: la búsqueda de commits, los eventos de push y los PR que abrió, revisó o fusionó.
 * - Linky solo lee: nunca crea, cambia ni borra nada en GitHub. El candado está aquí (`assertGitHubReadOnly`): toda petición pasa
 *   por él y solo salen GET y HEAD a la API, más los dos POST del acceso por dispositivo; GraphQL, solo consultas.
 * - Sin topes propios: los límites son los de la API. Se respetan sus encabezados (espera y reintenta), cada día queda en caché
 *   (ver `dayCacheMs`), las consultas repetidas van con ETag (If-None-Match), que no gastan cuota, y lo que no cambia (los commits
 *   entre dos versiones) se guarda para siempre.
 * - Las consultas de un día van a la vez, y nada se pide de los repos que la persona no usa como evidencia (evidence.ts).
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { zonedToUtc } from "../calendar/ics.js";
import { linkyDataDir } from "../security/paths.js";
import type { SecretStore } from "../security/secretStore.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import type { Commit } from "./git.js";
import type { PullRequestItem } from "./prs.js";
import { mockGitHubFetch } from "./githubFake.js";

/** Con LINKY_GITHUB_MODE=mock, el GitHub simulado (pruebas y recorridos de la web); si no, la API real. Siempre tras el candado. */
const defaultFetch = (): typeof fetch => readOnlyFetch(process.env.LINKY_GITHUB_MODE === "mock" ? mockGitHubFetch() : fetch);

// ---- candado de solo lectura, sin importar los permisos del token

/** Se intentó algo que no es leer: no sale nada. */
export class GitHubWriteBlocked extends Error {}
export const READ_ONLY_LINE = "Linky solo lee: nunca crea, cambia ni borra nada en GitHub.";
const DEVICE_PATHS = new Set(["/login/device/code", "/login/oauth/access_token"]);
const GRAPHQL_PATHS = new Set(["/graphql", "/api/graphql"]);

/**
 * Lanza antes de enviar si la petición no es de lectura. Pasan GET y HEAD; POST solo a los dos pasos del acceso por dispositivo
 * (en github.com o el servidor de GitHub Enterprise, no en la API) y a GraphQL con un documento que no tenga `mutation` ni
 * `subscription` (si la palabra aparece en cualquier parte, se rechaza).
 */
export function assertGitHubReadOnly(url: string, init: { method?: string; body?: unknown } = {}): void {
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new GitHubWriteBlocked(`${READ_ONLY_LINE} Se bloqueó ${method} a una dirección no válida.`);
  }
  if (method === "POST" && DEVICE_PATHS.has(u.pathname) && !u.search && u.host !== "api.github.com") return;
  if (method === "POST" && GRAPHQL_PATHS.has(u.pathname)) {
    let query = "";
    try {
      query = typeof init.body === "string" ? String((JSON.parse(init.body) as { query?: unknown }).query ?? "") : "";
    } catch {
      /* sin documento legible: se rechaza */
    }
    if (query.trim() && !/mutation|subscription/i.test(query)) return;
    throw new GitHubWriteBlocked(`${READ_ONLY_LINE} Se bloqueó un GraphQL que no es una consulta.`);
  }
  throw new GitHubWriteBlocked(`${READ_ONLY_LINE} Se bloqueó ${method} ${u.pathname}.`);
}

/** Cualquier fetch, con el candado delante: lo que no es lectura no sale. */
export function readOnlyFetch(f: typeof fetch): typeof fetch {
  const guarded = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    assertGitHubReadOnly(req ? req.url : String(input), { method: init?.method ?? req?.method, body: init?.body });
    return f(input, init);
  }) as typeof fetch & { readOnly?: true };
  guarded.readOnly = true;
  return guarded;
}
const guard = (f?: typeof fetch): typeof fetch => (f && (f as { readOnly?: true }).readOnly ? f : f ? readOnlyFetch(f) : defaultFetch());

export const GITHUB_SECRET_SERVICE = "linky-github";
/** El token entra por aquí cuando no hay terminal (la web): se lee una vez y se borra. */
export const GITHUB_TOKEN_INPUT_ENV = "LINKY_GITHUB_TOKEN_INPUT";
/**
 * client_id de la aplicación OAuth de Linky en github.com, para «Conectar con GitHub» (acceso por dispositivo). Es público y no
 * lleva secreto, como el que trae la CLI oficial de GitHub. Para mantenedores: es la aplicación OAuth «Linky» del dueño del
 * proyecto (Developer settings → OAuth Apps), con Device Flow activado, sin client secret y con tokens que no vencen.
 */
export const LINKY_GITHUB_OAUTH_CLIENT_ID = "Ov23li9nwI1keslTiJAi";
/** Reemplazo opcional del client_id (otra aplicación, o la de un GitHub Enterprise); vacío apaga el código y deja solo el token. */
export const GITHUB_CLIENT_ID_ENV = "LINKY_GITHUB_CLIENT_ID";
/** El client_id para ese GitHub: el del entorno, si está; si no, el de Linky, que solo sirve en github.com. Vacío: solo token. */
export function githubClientId(host = "github.com"): string {
  const env = process.env[GITHUB_CLIENT_ID_ENV];
  if (env !== undefined) return env.trim();
  return host === "github.com" ? LINKY_GITHUB_OAUTH_CLIENT_ID : "";
}

export type GitHubAccount = {
  /** github.com o el servidor de GitHub Enterprise. */
  host: string;
  login: string;
  id: number;
  name?: string;
  /** Verificados en la cuenta, más su correo privado de GitHub (noreply). */
  emails: string[];
  /** Los que agregó la persona: commits hechos con otro correo. */
  extraEmails: string[];
  /** Vencimiento del token, si GitHub lo informa (YYYY-MM-DD). */
  expiresOn?: string;
  /** fine-grained, classic u oauth (dispositivo). */
  tokenKind?: "fine-grained" | "classic" | "oauth" | "otro";
  /** El token alcanza repos privados: sí, no o según lo que se le dio (fine-grained). */
  privados?: "si" | "no" | "segun-el-token";
  /** Lo que este acceso no alcanza, dicho claro (con un token sin ciertos permisos): no es un fallo. */
  limites?: string[];
  connectedAt: string;
};
type Registry = { version: 1; accounts: GitHubAccount[] };

const registryFile = (dataDir?: string) => path.join(linkyDataDir(dataDir), "github.json");
const cacheDir = (dataDir?: string) => path.join(linkyDataDir(dataDir), "cache", "github");

export async function loadGitHubAccounts(dataDir?: string): Promise<GitHubAccount[]> {
  return (await readJsonFileOr<Registry>(registryFile(dataDir), { version: 1, accounts: [] })).accounts ?? [];
}
export async function saveGitHubAccounts(accounts: GitHubAccount[], dataDir?: string): Promise<void> {
  await writePrivateJson(registryFile(dataDir), { version: 1, accounts } satisfies Registry);
}

/** github.com o un servidor de GitHub Enterprise por su dirección (https, sin usuario ni ruta). */
export function githubHost(url?: string): string {
  if (!url?.trim()) return "github.com";
  let u: URL;
  try {
    u = new URL(url.trim().includes("://") ? url.trim() : `https://${url.trim()}`);
  } catch {
    throw new Error(`Dirección de GitHub no válida: ${url}`);
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search) throw new Error("La dirección de GitHub Enterprise va con https y sin ruta: https://github.tu-empresa.com");
  const host = u.host.toLowerCase();
  return host === "www.github.com" || host === "api.github.com" ? "github.com" : host;
}
export const apiBase = (host: string) => (host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`);
export const webBase = (host: string) => `https://${host}`;
export const accountKey = (a: { host: string; login: string }) => `${a.host}/${a.login.toLowerCase()}`;
const secretAccount = accountKey;

export const saveGitHubToken = (store: SecretStore, a: { host: string; login: string }, token: string) => store.set(GITHUB_SECRET_SERVICE, secretAccount(a), token.trim());
export const readGitHubToken = (store: SecretStore, a: { host: string; login: string }) => store.get(GITHUB_SECRET_SERVICE, secretAccount(a));
export const deleteGitHubToken = (store: SecretStore, a: { host: string; login: string }) => store.delete?.(GITHUB_SECRET_SERVICE, secretAccount(a));

/** GitHub no aceptó el token (vencido, revocado o sin permiso). */
export class GitHubAuthError extends Error {}
/** GitHub pidió esperar más de lo razonable para una consulta (su cuota por hora se acabó). */
export class GitHubRateError extends Error {}

type Reply = { status: number; json: unknown; headers: Headers };

/** Lo que más se espera de una vez a que GitHub libere su cuota; si pide más, se avisa en vez de quedarse colgado. */
const MAX_WAIT_S = 90;
const RETRIES = 3;
const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Cliente de la API de GitHub. Solo lee: `request` existe para que el candado se vea, y todo lo que no sea GET o HEAD se bloquea
 * antes de salir. Respeta los límites de GitHub (encabezados retry-after y x-ratelimit-*: espera y reintenta) y, con `etagDir`,
 * repite consultas con If-None-Match: un 304 no gasta cuota y devuelve lo guardado.
 */
export function createGitHubClient(input: { host: string; token: string; fetchImpl?: typeof fetch; etagDir?: string; sleep?: (ms: number) => Promise<void>; now?: () => number }) {
  const base = apiBase(input.host);
  const doFetch = guard(input.fetchImpl);
  const sleep = input.sleep ?? sleepMs;
  const now = input.now ?? Date.now;
  const etagFile = (url: string) => (input.etagDir ? path.join(input.etagDir, `${createHash("sha256").update(url).digest("hex").slice(0, 32)}.json`) : null);

  /** `immutable`: la respuesta nunca cambia (los commits entre dos versiones): si ya está guardada, no se pregunta. */
  async function request(method: string, pathAndQuery: string, body?: unknown, opts: { immutable?: boolean } = {}): Promise<Reply> {
    const url = `${base}${pathAndQuery}`;
    const init = { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
    assertGitHubReadOnly(url, init);
    const file = method === "GET" ? etagFile(url) : null;
    const saved = file ? await readFile(file, "utf8").then((t) => JSON.parse(t) as { etag: string; json: unknown }, () => null) : null;
    if (saved && opts.immutable) return { status: 200, json: saved.json, headers: new Headers() };
    for (let attempt = 0; ; attempt++) {
      const res = await doFetch(url, {
        ...init,
        headers: { Authorization: `Bearer ${input.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "linky", ...(saved?.etag ? { "If-None-Match": saved.etag } : {}) },
        // Una redirección podría llevarse el token a otro sitio: no se sigue.
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 304 && saved) return { status: 200, json: saved.json, headers: res.headers };
      const json = await res.json().catch(() => null);
      if (res.status === 401) throw new GitHubAuthError("GitHub no aceptó el token: venció, lo revocaron o está incompleto. Conéctalo de nuevo con uno nuevo.");
      const wait = rateWait(res, json, now());
      if (wait !== null) {
        if (wait > MAX_WAIT_S || attempt >= RETRIES) {
          const min = Math.max(1, Math.ceil(wait / 60));
          throw new GitHubRateError(`GitHub pidió esperar: se acabaron sus consultas por ahora. Vuelve a intentarlo en ${min} minuto${min === 1 ? "" : "s"}.`);
        }
        await sleep(wait * 1000);
        continue;
      }
      const etag = res.headers.get("etag");
      if (file && (etag || opts.immutable) && res.status === 200) {
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 }).catch(() => undefined);
        await writeFile(file, JSON.stringify({ etag: etag ?? "", json }), { mode: 0o600 }).catch(() => undefined);
      }
      return { status: res.status, json, headers: res.headers };
    }
  }
  const get = (pathAndQuery: string, opts?: { immutable?: boolean }) => request("GET", pathAndQuery, undefined, opts);
  async function ok(pathAndQuery: string): Promise<Reply> {
    const r = await get(pathAndQuery);
    if (r.status >= 400) throw new Error(`GitHub respondió ${r.status} en ${pathAndQuery.split("?")[0]}`);
    return r;
  }
  return { get, ok, request };
}

/** Segundos que pide esperar GitHub, o null si no es un límite. Límite secundario sin retry-after: un minuto, como dice GitHub. */
function rateWait(res: Response, json: unknown, nowMs: number): number | null {
  if (res.status !== 403 && res.status !== 429) return null;
  const after = res.headers.get("retry-after");
  if (after && Number.isFinite(Number(after))) return Math.max(1, Number(after));
  if (res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset") ?? 0) * 1000;
    return reset ? Math.max(1, Math.ceil((reset - nowMs) / 1000)) : 60;
  }
  const message = String((json as { message?: unknown } | null)?.message ?? "");
  return /secondary rate limit|rate limit/i.test(message) ? 60 : null;
}
export type GitHubClient = ReturnType<typeof createGitHubClient>;

/** Tipo de token por su prefijo (sin guardarlo ni mostrarlo). */
export function tokenKind(token: string): GitHubAccount["tokenKind"] {
  if (token.startsWith("github_pat_")) return "fine-grained";
  if (token.startsWith("ghp_")) return "classic";
  if (token.startsWith("gho_") || token.startsWith("ghu_")) return "oauth";
  return "otro";
}

/** La cuenta del token: quién es, sus correos verificados, si llega a lo privado y cuándo vence. */
export async function describeToken(input: { host: string; token: string; fetchImpl?: typeof fetch }): Promise<Omit<GitHubAccount, "extraEmails" | "connectedAt"> & { emailsNote?: string }> {
  const gh = createGitHubClient(input);
  const me = await gh.ok("/user");
  const user = me.json as { login?: string; id?: number; name?: string | null };
  if (!user?.login || !user.id) throw new Error("GitHub no devolvió la cuenta del token.");
  const kind = tokenKind(input.token);
  const scopes = (me.headers.get("x-oauth-scopes") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  // GitHub manda el vencimiento en una cabecera ("2026-03-01 12:00:00 UTC") cuando el token tiene uno.
  const expiry = me.headers.get("github-authentication-token-expiration");
  const expiresOn = expiry && /^\d{4}-\d{2}-\d{2}/.test(expiry) ? expiry.slice(0, 10) : undefined;
  const noreply = `${user.id}+${user.login}@users.noreply.${input.host === "github.com" ? "github.com" : input.host}`.toLowerCase();
  const legacy = `${user.login}@users.noreply.${input.host === "github.com" ? "github.com" : input.host}`.toLowerCase();
  let emails: string[] = [];
  let emailsNote: string | undefined;
  const r = await gh.get("/user/emails?per_page=100");
  if (r.status === 200 && Array.isArray(r.json)) emails = (r.json as Array<{ email?: string; verified?: boolean }>).filter((e) => e.verified && e.email).map((e) => e.email!.toLowerCase());
  else emailsNote = "El token no deja leer tus correos: agrega con «github emails --add» los correos con que haces commits.";
  const privados = kind === "fine-grained" ? "segun-el-token" : kind === "classic" || kind === "oauth" ? (scopes.includes("repo") ? "si" : "no") : undefined;
  const limites = [...(privados === "no" ? ["este token no ve repos privados"] : []), ...(emailsNote ? ["este token no deja leer tus correos"] : []), ...((kind === "classic" || kind === "oauth") && scopes.length && !scopes.some((s) => /^(read:org|admin:org|write:org)$/.test(s)) ? ["este token no ve tus organizaciones"] : [])];
  return {
    host: input.host,
    login: user.login,
    id: user.id,
    ...(user.name ? { name: user.name } : {}),
    emails: [...new Set([...emails, noreply, legacy])],
    ...(expiresOn ? { expiresOn } : {}),
    tokenKind: kind,
    ...(privados ? { privados } : {}),
    ...(limites.length ? { limites } : {}),
    ...(emailsNote ? { emailsNote } : {}),
  };
}

// ---- relación con Azure Boards

/** Work items mencionados en un texto: AB#123 (Azure Boards), y los números de las Tasks y HU que la persona tiene ese día. */
export function boardRefs(text: string, known: Iterable<number> = []): number[] {
  const out = new Set<number>([...text.matchAll(/\bAB#(\d{2,8})\b/gi)].map((m) => Number(m[1])));
  const ids = new Set(known);
  if (ids.size) for (const m of text.matchAll(/(?<![\w.])#?(\d{3,8})(?![\w.])/g)) if (ids.has(Number(m[1]))) out.add(Number(m[1]));
  return [...out];
}

// ---- actividad de un día

export type GitHubDay = { commits: Commit[]; prs: PullRequestItem[]; avisos: string[] };

type SearchCommit = { sha: string; html_url: string; commit: { message: string; author?: { date?: string; email?: string }; committer?: { date?: string } }; repository: { full_name: string; private?: boolean; html_url: string } };
type SearchIssue = { number: number; title: string; body?: string | null; html_url: string; state: string; created_at: string; closed_at?: string | null; repository_url: string; pull_request?: { merged_at?: string | null; html_url?: string }; user?: { login?: string } };
type GhEvent = { type: string; created_at: string; public?: boolean; repo: { name: string }; payload: { ref?: string; head?: string; before?: string; commits?: Array<{ sha: string; message: string; author?: { email?: string } }>; action?: string; pull_request?: { number: number; title: string; html_url: string; merged?: boolean; head?: { ref?: string }; body?: string | null; user?: { login?: string } }; review?: unknown } };

const ymd = (iso: string, tz: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: tz });

/**
 * Lo de una cuenta en un día. `known`: Tasks y HU del día, para relacionar números sin AB#. `counts`: si un repo cuenta como
 * evidencia (los demás no se piden ni se devuelven); `rules`: su huella, para no reutilizar lo guardado con otras reglas.
 */
export async function githubDayFor(input: { account: GitHubAccount; token: string; dateYmd: string; timeZone: string; known?: number[]; fetchImpl?: typeof fetch; dataDir?: string; now?: () => number; sleep?: (ms: number) => Promise<void>; counts?: (repo: string) => boolean; rules?: string }): Promise<GitHubDay> {
  const { account: a, dateYmd, timeZone } = input;
  const key = `${emailsKey(a)}|${input.rules ?? ""}`;
  const cached = await readCache(a, dateYmd, timeZone, key, input.dataDir, input.now);
  const raw = cached ?? (await fetchDay(input));
  if (!cached) await writeCache(a, dateYmd, raw, key, input.dataDir, input.now);
  return relate(raw, a, input.known ?? []);
}

type RawDay = { commits: Array<Omit<Commit, "workItems"> & { branch?: string }>; prs: Array<Omit<PullRequestItem, "workItems"> & { text: string }>; avisos: string[] };

/** Consultas a la vez por cuenta: GitHub pide no lanzar muchas en paralelo (límite secundario). */
const GITHUB_PARALLEL = 6;

async function fetchDay(input: { account: GitHubAccount; token: string; dateYmd: string; timeZone: string; fetchImpl?: typeof fetch; dataDir?: string; sleep?: (ms: number) => Promise<void>; counts?: (repo: string) => boolean }): Promise<RawDay> {
  const counts = input.counts ?? (() => true);
  const { account: a, dateYmd, timeZone } = input;
  const gh = createGitHubClient({ host: a.host, token: input.token, fetchImpl: input.fetchImpl, etagDir: path.join(cacheDir(input.dataDir), "etag", safeKey(a)), sleep: input.sleep });
  const [y, m, d] = dateYmd.split("-").map(Number);
  const from = new Date(zonedToUtc(y, m, d, 0, 0, 0, timeZone));
  const to = new Date(from.getTime() + 86_400_000 - 1000);
  const range = `${from.toISOString().slice(0, 19)}+00:00..${to.toISOString().slice(0, 19)}+00:00`;
  const inDay = (iso?: string | null) => Boolean(iso) && ymd(iso!, timeZone) === dateYmd;
  const mine = new Set([...a.emails, ...a.extraEmails].map((e) => e.toLowerCase()));
  const commits = new Map<string, RawDay["commits"][number]>();
  const avisos: string[] = [];
  const add = (c: RawDay["commits"][number]) => commits.set(c.sha, { ...commits.get(c.sha), ...c, branch: c.branch ?? commits.get(c.sha)?.branch });
  const fromSearch = (it: SearchCommit) => add({ repo: it.repository.full_name, sha: it.sha, short: it.sha.slice(0, 8), time: it.commit.author?.date ?? it.commit.committer?.date ?? "", message: it.commit.message.split("\n")[0], url: it.html_url, source: "github", privado: Boolean(it.repository.private) });

  // Todas las páginas que GitHub dé: el final lo pone su API (una página corta, o 422 pasado su máximo).
  async function* pages<T>(pathAndQuery: string, pick: (json: unknown) => T[] | null): AsyncGenerator<{ status: number; items: T[] }> {
    for (let page = 1; ; page++) {
      const r = await gh.get(`${pathAndQuery}${pathAndQuery.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      const items = r.status === 200 ? pick(r.json) : null;
      yield { status: r.status, items: items ?? [] };
      if (!items || items.length < 100) return;
    }
  }

  // Las tres fuentes a la vez: búsqueda de commits, eventos y PR por búsqueda.
  // 1) Búsqueda de commits: por su cuenta y por cada correo agregado que GitHub no asocia a la cuenta. Solo ve la rama principal.
  const queries = [`author:${a.login}`, ...a.extraEmails.map((e) => `author-email:${e}`)];
  const searched = Promise.all(
    queries.map(async (q) => {
      const found: SearchCommit[] = [];
      for await (const p of pages<SearchCommit>(`/search/commits?q=${encodeURIComponent(`${q} author-date:${range}`)}&sort=author-date`, (j) => (j as { items?: SearchCommit[] } | null)?.items ?? null)) {
        if (p.status === 200) found.push(...p.items);
        else if (p.status !== 422) avisos.push(`La búsqueda de commits de ${a.login} respondió ${p.status}.`);
      }
      return found;
    }),
  );

  // 2) Eventos: los push a cualquier rama (también privados, si el token es de la persona) y los PR que abrió, revisó o fusionó.
  // Vienen del más nuevo al más viejo: se deja de pedir cuando ya pasaron el día.
  const listed = (async () => {
    const events: GhEvent[] = [];
    for await (const p of pages<GhEvent>(`/users/${encodeURIComponent(a.login)}/events`, (j) => (Array.isArray(j) ? (j as GhEvent[]) : null))) {
      events.push(...p.items);
      if (p.items.some((e) => e.created_at < from.toISOString())) break;
    }
    return events.filter((x) => inDay(x.created_at) && counts(x.repo.name));
  })();

  // 3) PR por búsqueda, para los días que los eventos ya no alcanzan (GitHub guarda 90 días y 300 eventos).
  const prSearch = Promise.all(
    ([[`type:pr author:${a.login} updated:${range}`, "autor"], [`type:pr reviewed-by:${a.login} updated:${range}`, "revisor"]] as const).map(async ([q, kind]) => {
      const found: SearchIssue[] = [];
      for await (const p of pages<SearchIssue>(`/search/issues?q=${encodeURIComponent(q)}`, (j) => (j as { items?: SearchIssue[] } | null)?.items ?? null)) found.push(...p.items);
      return { kind, found };
    }),
  );

  const [byAuthor, events, byPrSearch] = await Promise.all([searched, listed, prSearch]);
  for (const it of byAuthor.flat()) if (counts(it.repository.full_name)) fromSearch(it);

  // GitHub ya no siempre manda los commits en el evento: se piden entre el antes y el después (no cambian: quedan guardados).
  const pushes = events.filter((e) => e.type === "PushEvent");
  const lists = await mapLimit(pushes, GITHUB_PARALLEL, async (e) => {
    let list = e.payload.commits;
    if (!list?.length && e.payload.before && e.payload.head && !/^0+$/.test(e.payload.before)) {
      const r = await gh.get(`/repos/${e.repo.name}/compare/${e.payload.before}...${e.payload.head}`, { immutable: true });
      const got = (r.json as { commits?: Array<{ sha: string; commit: { message: string; author?: { email?: string; date?: string } } }> } | null)?.commits ?? [];
      list = got.map((c) => ({ sha: c.sha, message: c.commit.message, author: { email: c.commit.author?.email } }));
    }
    return list ?? [];
  });
  pushes.forEach((e, i) => {
    const branch = e.payload.ref?.replace(/^refs\/heads\//, "");
    for (const c of lists[i]) {
      if (c.author?.email && !mine.has(c.author.email.toLowerCase())) continue;
      add({ repo: e.repo.name, sha: c.sha, short: c.sha.slice(0, 8), time: commits.get(c.sha)?.time || e.created_at, message: c.message.split("\n")[0], url: `${webBase(a.host)}/${e.repo.name}/commit/${c.sha}`, source: "github", privado: e.public === false, ...(branch ? { branch } : {}) });
    }
  });
  const prs = new Map<string, RawDay["prs"][number]>();
  for (const e of events) {
    if (e.type !== "PullRequestEvent" && e.type !== "PullRequestReviewEvent") continue;
    const pr = e.payload.pull_request;
    if (!pr) continue;
    const event: PullRequestItem["event"] | null = e.type === "PullRequestReviewEvent" ? "revisado" : e.payload.action === "opened" ? "creado" : e.payload.action === "closed" ? (pr.merged ? "fusionado" : "cerrado") : null;
    if (event) prs.set(`${pr.html_url}:${event}`, { id: pr.number, title: pr.title, status: pr.merged ? "merged" : e.payload.action ?? "", repo: e.repo.name, project: e.repo.name.split("/")[0], url: pr.html_url, event, source: "github", privado: e.public === false, text: `${pr.title}\n${pr.head?.ref ?? ""}\n${pr.body ?? ""}` });
  }
  for (const { kind, found } of byPrSearch) {
    for (const it of found) {
      const repo = it.repository_url.split("/repos/")[1] ?? "";
      if (!counts(repo)) continue;
      const merged = it.pull_request?.merged_at;
      const events: Array<PullRequestItem["event"]> = kind === "revisor" ? ["revisado"] : [...(inDay(it.created_at) ? (["creado"] as const) : []), ...(merged && inDay(merged) ? (["fusionado"] as const) : !merged && inDay(it.closed_at) ? (["cerrado"] as const) : [])];
      for (const event of events) {
        const key = `${it.html_url}:${event}`;
        if (!prs.has(key)) prs.set(key, { id: it.number, title: it.title, status: merged ? "merged" : it.state, repo, project: repo.split("/")[0], url: it.html_url, event, source: "github", text: `${it.title}\n${it.body ?? ""}` });
      }
    }
  }
  return { commits: [...commits.values()].filter((c) => !c.time || inDay(c.time)), prs: [...prs.values()], avisos };
}

function relate(raw: RawDay, a: GitHubAccount, known: number[]): GitHubDay {
  const commits = raw.commits.map(({ branch, ...c }) => ({ ...c, account: a.login, ...(branch ? { branch } : {}), workItems: boardRefs(`${c.message}\n${branch ?? ""}`, known) }));
  const prs = raw.prs.map(({ text, ...p }) => ({ ...p, account: a.login, workItems: boardRefs(text, known) }));
  return { commits, prs, avisos: raw.avisos };
}

// ---- caché en disco (sin secretos: commits y PR ya visibles para la persona)

/**
 * Cuánto sirve lo guardado de un día: hoy, 5 minutos; los dos días siguientes, una hora (lo escrito ese día aún puede subirse);
 * después, siempre (un día pasado ya no cambia).
 */
export function dayCacheMs(dateYmd: string, timeZone: string, nowMs: number): number {
  const today = new Date(nowMs).toLocaleDateString("en-CA", { timeZone });
  if (dateYmd >= today) return 5 * 60_000;
  const days = Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${dateYmd}T12:00:00Z`)) / 86_400_000);
  return days <= 2 ? 3_600_000 : Number.POSITIVE_INFINITY;
}

/** Aplica `fn` a todos con un máximo a la vez; el resultado conserva el orden. */
async function mapLimit<T, R>(items: T[], parallel: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, worker));
  return out;
}
const safeKey = (a: { host: string; login: string }) => accountKey(a).replace(/[^a-z0-9._-]/gi, "_");
const cacheFile = (a: GitHubAccount, dateYmd: string, dataDir?: string) => path.join(cacheDir(dataDir), `${safeKey(a)}-${dateYmd}.json`);

async function readCache(a: GitHubAccount, dateYmd: string, timeZone: string, key: string, dataDir?: string, now = Date.now): Promise<RawDay | null> {
  try {
    const j = JSON.parse(await readFile(cacheFile(a, dateYmd, dataDir), "utf8")) as { at: number; day: RawDay; emails: string };
    // Vale según cuándo se guardó: lo leído el mismo día o poco después vence; lo leído con el día ya cerrado, no.
    if (j.emails !== key || now() - j.at > dayCacheMs(dateYmd, timeZone, j.at)) return null;
    return j.day;
  } catch {
    return null;
  }
}
async function writeCache(a: GitHubAccount, dateYmd: string, day: RawDay, key: string, dataDir?: string, now = Date.now) {
  try {
    await mkdir(cacheDir(dataDir), { recursive: true, mode: 0o700 });
    await writeFile(cacheFile(a, dateYmd, dataDir), JSON.stringify({ at: now(), emails: key, day }), { mode: 0o600 });
  } catch {
    /* sin caché se vuelve a pedir la próxima vez */
  }
}
const emailsKey = (a: GitHubAccount) => [...a.emails, ...a.extraEmails].sort().join(",");

/** Borra lo guardado de una cuenta (al desconectarla o al cambiar sus correos). */
export async function forgetGitHubCache(a: GitHubAccount, dataDir?: string): Promise<void> {
  const { readdir, rm } = await import("node:fs/promises");
  const prefix = `${safeKey(a)}-`;
  await rm(path.join(cacheDir(dataDir), "etag", safeKey(a)), { recursive: true, force: true });
  for (const f of await readdir(cacheDir(dataDir)).catch(() => [] as string[])) if (f.startsWith(prefix)) await rm(path.join(cacheDir(dataDir), f), { force: true });
}

// ---- «Conectar con GitHub»: inicio por dispositivo con la aplicación OAuth de Linky (sin secreto)

/**
 * Permisos que se piden: todo lo de la cuenta, público y privado (sus repos, los de otras personas y los de sus organizaciones).
 * GitHub no ofrece `repo` de solo lectura; el candado de este archivo hace que Linky solo lea.
 */
export const DEVICE_SCOPES = "repo read:org read:user user:email";

/** Lo que se guarda entre empezar y terminar: el código de sondeo es secreto (con él se obtiene el acceso), nunca se imprime. */
export type DevicePending = { host: string; device: string; interval: number; expiresAt: number };
const DEVICE_ACCOUNT = (host: string) => `device:${host}`;
export const saveDevicePending = (store: SecretStore, p: DevicePending) => store.set(GITHUB_SECRET_SERVICE, DEVICE_ACCOUNT(p.host), JSON.stringify(p));
export async function readDevicePending(store: SecretStore, host: string): Promise<DevicePending | null> {
  const raw = await store.get(GITHUB_SECRET_SERVICE, DEVICE_ACCOUNT(host));
  try {
    return raw ? (JSON.parse(raw) as DevicePending) : null;
  } catch {
    return null;
  }
}
export const clearDevicePending = (store: SecretStore, host: string) => store.delete?.(GITHUB_SECRET_SERVICE, DEVICE_ACCOUNT(host));

const post = async (url: string, body: unknown, fetchImpl?: typeof fetch) => {
  const res = await guard(fetchImpl)(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "linky" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  return { ok: res.ok, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
};

export async function startDeviceFlow(input: { host: string; clientId: string; fetchImpl?: typeof fetch }): Promise<{ device: string; code: string; url: string; interval: number; expiresIn: number }> {
  const r = await post(`${webBase(input.host)}/login/device/code`, { client_id: input.clientId, scope: DEVICE_SCOPES }, input.fetchImpl);
  const j = r.json;
  if (j?.error === "device_flow_disabled") throw new Error("La aplicación de GitHub no tiene activado el acceso por dispositivo (Device Flow).");
  if (!r.ok || typeof j?.device_code !== "string" || typeof j.user_code !== "string") throw new Error(j?.error === "unauthorized_client" || j?.error === "Not Found" ? "GitHub no reconoce la aplicación de Linky: revisa el client_id." : "GitHub no inició el acceso por dispositivo.");
  return { device: j.device_code, code: j.user_code, url: typeof j.verification_uri === "string" ? j.verification_uri : `${webBase(input.host)}/login/device`, interval: Number(j.interval ?? 5), expiresIn: Number(j.expires_in ?? 900) };
}

export type DevicePoll = { token: string } | { pending: true; slowDown: boolean; interval?: number };

/** Una consulta: el acceso, o que todavía falta (con «slow_down», GitHub pide esperar más entre consultas). Lanza si venció o se negó. */
export async function pollDeviceFlow(input: { host: string; clientId: string; device: string; fetchImpl?: typeof fetch }): Promise<DevicePoll> {
  const r = await post(`${webBase(input.host)}/login/oauth/access_token`, { client_id: input.clientId, device_code: input.device, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }, input.fetchImpl);
  const j = r.json;
  if (typeof j?.access_token === "string") return { token: j.access_token };
  if (j?.error === "authorization_pending") return { pending: true, slowDown: false };
  if (j?.error === "slow_down") return { pending: true, slowDown: true, ...(typeof j.interval === "number" ? { interval: j.interval } : {}) };
  if (j?.error === "expired_token") throw new Error("El código de GitHub venció sin que se autorizara: empieza de nuevo.");
  if (j?.error === "access_denied") throw new Error("Se canceló la autorización en GitHub: no se conectó nada.");
  throw new Error("GitHub no entregó el acceso: empieza de nuevo.");
}
