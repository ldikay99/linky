/**
 * GitHub simulado, con datos sintéticos: lo usan las pruebas y LINKY_GITHUB_MODE=mock (para recorrer la web sin GitHub). Responde la
 * cuenta, sus correos, la búsqueda de commits y de PR, los eventos, la comparación entre commits y el acceso por dispositivo, y cuenta
 * cada consulta para comprobar la caché y los límites.
 */
export type FakeGitHubOptions = {
  login?: string;
  id?: number;
  emails?: string[];
  /** Commits que da la búsqueda (solo la rama principal). */
  searchCommits?: Array<{ sha: string; message: string; date: string; repo: string; private?: boolean; email?: string }>;
  /** Eventos de la persona (push y PR). */
  events?: unknown[];
  /** Comparación entre dos commits: `${repo}:${before}...${head}`. */
  compare?: Record<string, Array<{ sha: string; message: string; email: string; date: string }>>;
  /** PR por búsqueda, según la consulta contenga `author:` o `reviewed-by:`. */
  prs?: { author?: unknown[]; reviewer?: unknown[] };
  /** Token que se acepta; cualquier otro responde 401. */
  token?: string;
  /** Vencimiento del token como lo manda GitHub. */
  expiration?: string;
  scopes?: string;
  /** Sin permiso para leer los correos. */
  noEmails?: boolean;
  /** Respuestas del acceso por dispositivo, en orden. */
  device?: Array<"pending" | "slow_down" | "expired" | "denied" | "ok">;
  /** Responde 403 por límite a partir de esta consulta de búsqueda. */
  rateAfter?: number;
};

export function createFakeGitHub(o: FakeGitHubOptions = {}) {
  const login = o.login ?? "persona-demo";
  const id = o.id ?? 1001;
  const calls: string[] = [];
  let searches = 0;
  let polls = 0;
  const deviceScopes: string[] = [];
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const route = `${url.pathname}${url.search}`;
    calls.push(`${init?.method ?? "GET"} ${route}`);
    if (url.pathname.endsWith("/login/device/code")) {
      deviceScopes.push(String((JSON.parse(String(init?.body ?? "{}")) as { scope?: string }).scope ?? ""));
      return json({ device_code: "codigo-de-sondeo-sintetico", user_code: "ABCD-1234", verification_uri: `${url.origin}/login/device`, interval: 5, expires_in: 900 });
    }
    if (url.pathname.endsWith("/login/oauth/access_token")) {
      const step = (o.device ?? ["pending", "ok"])[Math.min(polls++, (o.device ?? ["pending", "ok"]).length - 1)];
      if (step === "ok") return json({ access_token: o.token ?? "gho_tokensintetico", token_type: "bearer", scope: o.scopes ?? "read:user,user:email" });
      return json({ error: { pending: "authorization_pending", slow_down: "slow_down", expired: "expired_token", denied: "access_denied" }[step], ...(step === "slow_down" ? { interval: 10 } : {}) });
    }
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    if (o.token && auth !== `Bearer ${o.token}`) return json({ message: "Bad credentials" }, 401);
    const path = url.pathname.replace(/^\/api\/v3/, "");
    if (path === "/user") return json({ login, id, name: "Persona Demo" }, 200, { ...(o.expiration ? { "github-authentication-token-expiration": o.expiration } : {}), ...(o.scopes !== undefined ? { "x-oauth-scopes": o.scopes } : {}) });
    if (path === "/user/emails") return o.noEmails ? json({ message: "Resource not accessible by integration" }, 403) : json((o.emails ?? ["persona.demo@example.com"]).map((email) => ({ email, verified: true, primary: false })));
    if (path === "/rate_limit") return json({ resources: { search: { remaining: 30 - searches } } });
    if (path.startsWith("/search/")) {
      searches++;
      if (o.rateAfter !== undefined && searches > o.rateAfter) return json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 120) });
      const q = url.searchParams.get("q") ?? "";
      if (path === "/search/commits") {
        const byEmail = /author-email:(\S+)/.exec(q)?.[1];
        const items = (o.searchCommits ?? []).filter((c) => (byEmail ? c.email === byEmail : (c.email ?? "persona.demo@example.com") !== "solo-por-correo@example.com"));
        return json({ total_count: items.length, items: items.map((c) => ({ sha: c.sha, html_url: `https://github.com/${c.repo}/commit/${c.sha}`, commit: { message: c.message, author: { date: c.date, email: c.email } }, repository: { full_name: c.repo, private: Boolean(c.private), html_url: `https://github.com/${c.repo}` } })) });
      }
      if (path === "/search/issues") return json({ items: (/reviewed-by:/.test(q) ? o.prs?.reviewer : o.prs?.author) ?? [] });
    }
    if (path === `/users/${login}/events`) return json(url.searchParams.get("page") === "1" ? (o.events ?? []) : []);
    const cmp = /^\/repos\/(.+)\/compare\/(.+)$/.exec(path);
    if (cmp) {
      const list = o.compare?.[`${cmp[1]}:${decodeURIComponent(cmp[2])}`] ?? [];
      return json({ commits: list.map((c) => ({ sha: c.sha, commit: { message: c.message, author: { email: c.email, date: c.date } } })) });
    }
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls, searches: () => searches, deviceScopes };
}

/** El GitHub simulado de LINKY_GITHUB_MODE=mock: un día con trabajo en un repo público y otro privado, y un PR. */
export function mockGitHubFetch(): typeof fetch {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: process.env.LINKY_TZ || "America/Bogota" });
  const at = (h: number) => new Date(`${today}T${String(h).padStart(2, "0")}:00:00-05:00`).toISOString();
  return createFakeGitHub({
    searchCommits: [{ sha: "1".repeat(40), message: "feat: tablero por canal AB#4102", date: at(10), repo: "equipo-demo/tablero" }],
    events: [
      { type: "PushEvent", created_at: at(15), public: false, repo: { name: "persona-demo/notas-privadas" }, payload: { ref: "refs/heads/4102-filtros", commits: [{ sha: "2".repeat(40), message: "fix: filtro por fecha", author: { email: "persona.demo@example.com" } }] } },
      { type: "PullRequestEvent", created_at: at(16), public: true, repo: { name: "equipo-demo/tablero" }, payload: { action: "opened", pull_request: { number: 7, title: "Tablero por canal AB#4102", html_url: "https://github.com/equipo-demo/tablero/pull/7", head: { ref: "feature/tablero" } } } },
    ],
    scopes: "repo, read:org, read:user, user:email",
    device: ["ok"],
  }).fetch;
}
