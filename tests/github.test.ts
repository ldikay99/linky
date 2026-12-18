/**
 * GitHub como evidencia de desarrollo, contra un GitHub simulado con datos sintéticos (ninguna prueba llama a la API real):
 * la cuenta y sus correos, el trabajo del día en cualquier repo y con cualquier correo, su relación con las Tasks, la caché y los
 * límites de la API, el inicio por dispositivo y la unión con lo de Azure Repos sin repetir commits.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { devDay, devView } from "../agent/lib/cli/devCmd.js";
import {
  githubClientId,
  LINKY_GITHUB_OAUTH_CLIENT_ID,
  GitHubAuthError,
  GitHubRateError,
  boardRefs,
  describeToken,
  DEVICE_SCOPES,
  assertGitHubReadOnly,
  createGitHubClient,
  GitHubWriteBlocked,
  readOnlyFetch,
  githubDayFor,
  githubHost,
  pollDeviceFlow,
  saveGitHubAccounts,
  saveGitHubToken,
  startDeviceFlow,
  type GitHubAccount,
} from "../agent/lib/dev/github.js";
import { createFakeGitHub } from "../agent/lib/dev/githubFake.js";
import { logicalSecretName, SECRET_NAME } from "../agent/lib/security/secretAudit.js";
import { clearSessionSecretsForTests, openSecretStore } from "../agent/lib/security/secretStore.js";
import { tempDir } from "./support/tempDir.js";

const TZ = "America/Bogota";
const DAY = "2026-11-24";
const at = (hhmm: string) => new Date(`${DAY}T${hhmm}:00-05:00`).toISOString();
const sha = (c: string) => c.repeat(40);
const account = (over: Partial<GitHubAccount> = {}): GitHubAccount => ({ host: "github.com", login: "persona-demo", id: 1001, emails: ["persona.demo@example.com", "1001+persona-demo@users.noreply.github.com"], extraEmails: [], connectedAt: at("08:00"), ...over });

/** Un día de trabajo: commits en la rama principal (búsqueda), en otra rama (eventos), uno ajeno y PR abiertos, fusionados y revisados. */
function workDay() {
  return createFakeGitHub({
    token: "ghp_sintetico",
    searchCommits: [
      { sha: sha("a"), message: "feat: tablero por canal AB#4102\n\ndetalle", date: at("10:15"), repo: "equipo-demo/tablero" },
      { sha: sha("b"), message: "docs: notas de la versión", date: at("11:00"), repo: "otra-org/libreria", private: true },
      { sha: sha("9"), message: "chore: del día anterior", date: "2026-11-24T03:00:00Z", repo: "equipo-demo/tablero" },
      { sha: sha("e"), message: "fix: con el correo de la casa", date: at("19:00"), repo: "persona-demo/personal", email: "solo-por-correo@example.com" },
    ],
    events: [
      { type: "PushEvent", created_at: at("15:00"), public: false, repo: { name: "persona-demo/privado" }, payload: { ref: "refs/heads/4105-filtros", commits: [
        { sha: sha("c"), message: "fix: filtro por fecha", author: { email: "persona.demo@example.com" } },
        { sha: sha("d"), message: "fix: de otra persona", author: { email: "otra@example.com" } },
      ] } },
      // Un push sin la lista de commits: se pide la comparación.
      { type: "PushEvent", created_at: at("16:00"), public: true, repo: { name: "equipo-demo/tablero" }, payload: { ref: "refs/heads/main", before: sha("1"), head: sha("2") } },
      { type: "PullRequestEvent", created_at: at("16:30"), public: true, repo: { name: "equipo-demo/tablero" }, payload: { action: "opened", pull_request: { number: 7, title: "Tablero por canal", html_url: "https://github.com/equipo-demo/tablero/pull/7", head: { ref: "AB#4102-tablero" } } } },
      { type: "PullRequestReviewEvent", created_at: at("17:00"), public: true, repo: { name: "otra-org/libreria" }, payload: { action: "created", pull_request: { number: 3, title: "Ajuste de fechas", html_url: "https://github.com/otra-org/libreria/pull/3" } } },
      { type: "PushEvent", created_at: "2026-11-23T15:00:00Z", public: true, repo: { name: "equipo-demo/tablero" }, payload: { commits: [{ sha: sha("8"), message: "ayer", author: { email: "persona.demo@example.com" } }] } },
    ],
    compare: { [`equipo-demo/tablero:${sha("1")}...${sha("2")}`]: [{ sha: sha("2"), message: "refactor: consulta 4102", email: "persona.demo@example.com", date: at("15:55") }] },
    prs: {
      author: [{ number: 5, title: "Consultas por canal", body: "Cierra la Task 4105", html_url: "https://github.com/equipo-demo/tablero/pull/5", state: "closed", created_at: "2026-11-20T15:00:00Z", closed_at: at("12:00"), repository_url: "https://api.github.com/repos/equipo-demo/tablero", pull_request: { merged_at: at("12:00") } }],
    },
  });
}

let dataDir: string;
beforeEach(async () => {
  dataDir = await tempDir("linky-github-");
  process.env.LINKY_SECRET_BACKEND = "session";
  clearSessionSecretsForTests();
});
afterEach(() => clearSessionSecretsForTests());

describe("la cuenta del token", () => {
  it("quién es, sus correos verificados más el privado de GitHub, cuándo vence y si alcanza lo privado", async () => {
    const gh = createFakeGitHub({ token: "ghp_sintetico", emails: ["persona.demo@example.com", "personal@example.org"], expiration: "2027-02-01 12:00:00 UTC", scopes: "repo, read:user" });
    const me = await describeToken({ host: "github.com", token: "ghp_sintetico", fetchImpl: gh.fetch });
    expect(me).toMatchObject({ login: "persona-demo", id: 1001, expiresOn: "2027-02-01", tokenKind: "classic", privados: "si" });
    expect(me.emails).toEqual(expect.arrayContaining(["persona.demo@example.com", "personal@example.org", "1001+persona-demo@users.noreply.github.com"]));
    const fine = await describeToken({ host: "github.com", token: "github_pat_sintetico", fetchImpl: createFakeGitHub({ noEmails: true }).fetch });
    expect(fine).toMatchObject({ tokenKind: "fine-grained", privados: "segun-el-token" });
    expect(fine.emailsNote).toMatch(/github emails --add/);
    await expect(describeToken({ host: "github.com", token: "otro", fetchImpl: gh.fetch })).rejects.toBeInstanceOf(GitHubAuthError);
  });

  it("GitHub Enterprise por su dirección, siempre con https y sin ruta", () => {
    expect([githubHost(), githubHost("https://github.com"), githubHost("github.empresa-demo.com")]).toEqual(["github.com", "github.com", "github.empresa-demo.com"]);
    for (const bad of ["http://github.empresa-demo.com", "https://usuario@github.empresa-demo.com", "https://github.empresa-demo.com/org"]) expect(() => githubHost(bad)).toThrow();
  });

  it("«Conectar con GitHub» usa la aplicación de Linky en github.com; el entorno la reemplaza o la apaga", () => {
    const saved = process.env.LINKY_GITHUB_CLIENT_ID;
    try {
      delete process.env.LINKY_GITHUB_CLIENT_ID;
      expect(LINKY_GITHUB_OAUTH_CLIENT_ID).toMatch(/^[A-Za-z0-9]{20}$/);
      expect(githubClientId()).toBe(LINKY_GITHUB_OAUTH_CLIENT_ID);
      // La aplicación de Linky es de github.com: con un GitHub Enterprise, token (salvo que el entorno ponga otra).
      expect(githubClientId("github.empresa-demo.com")).toBe("");
      process.env.LINKY_GITHUB_CLIENT_ID = "otra-aplicacion";
      expect(githubClientId("github.empresa-demo.com")).toBe("otra-aplicacion");
      process.env.LINKY_GITHUB_CLIENT_ID = "";
      expect(githubClientId()).toBe("");
    } finally {
      if (saved === undefined) delete process.env.LINKY_GITHUB_CLIENT_ID;
      else process.env.LINKY_GITHUB_CLIENT_ID = saved;
    }
  });

  it("el token se audita como github.token, sin el valor", () => {
    const name = logicalSecretName("linky-github", "github.com/persona-demo");
    expect(name).toBe("github.token:github.com-persona-demo");
    expect(SECRET_NAME.test(name!)).toBe(true);
  });
});

describe("el trabajo de un día", () => {
  it("en cualquier repo y rama, solo lo de la persona, del día en su zona, con su fuente y si es privado", async () => {
    const gh = workDay();
    const day = await githubDayFor({ account: account(), token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: gh.fetch, dataDir });
    const bySha = new Map(day.commits.map((c) => [c.sha, c]));
    expect([...bySha.keys()].sort()).toEqual([sha("2"), sha("a"), sha("b"), sha("c")].sort());
    expect(bySha.get(sha("a"))).toMatchObject({ repo: "equipo-demo/tablero", source: "github", privado: false, workItems: [4102], url: `https://github.com/equipo-demo/tablero/commit/${sha("a")}`, message: "feat: tablero por canal AB#4102" });
    expect(bySha.get(sha("b"))).toMatchObject({ privado: true });
    expect(bySha.get(sha("c"))).toMatchObject({ repo: "persona-demo/privado", privado: true, branch: "4105-filtros", account: "persona-demo" });
    expect(day.prs.map((p) => `${p.id}:${p.event}`).sort()).toEqual(["3:revisado", "5:fusionado", "7:creado"]);
    expect(day.prs.find((p) => p.id === 7)?.workItems).toEqual([4102]);
  });

  it("los números de las Tasks y HU del día se relacionan aunque no lleven AB#; otros números no", async () => {
    const day = await githubDayFor({ account: account(), token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, known: [4105, 4102], fetchImpl: workDay().fetch, dataDir });
    const bySha = new Map(day.commits.map((c) => [c.sha, c.workItems]));
    expect(bySha.get(sha("c"))).toEqual([4105]); // por la rama 4105-filtros
    expect(bySha.get(sha("2"))).toEqual([4102]); // «consulta 4102» en el mensaje
    expect(day.prs.find((p) => p.id === 5)?.workItems).toEqual([4105]); // «la Task 4105» en la descripción
    expect(boardRefs("arreglo de la Task #1234 y la versión 2.4105", [1234, 4105])).toEqual([1234]);
    expect(boardRefs("AB#77 y 999", [])).toEqual([77]);
  });

  it("un correo agregado encuentra lo que GitHub no asocia a la cuenta", async () => {
    const day = await githubDayFor({ account: account({ extraEmails: ["solo-por-correo@example.com"] }), token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: workDay().fetch, dataDir });
    expect(day.commits.map((c) => c.sha)).toContain(sha("e"));
  });

  it("pocas consultas: una búsqueda por cuenta y correo agregado, y el día queda en caché", async () => {
    const gh = workDay();
    const a = account({ extraEmails: ["solo-por-correo@example.com"] });
    await githubDayFor({ account: a, token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: gh.fetch, dataDir });
    expect(gh.searches()).toBe(4); // commits por cuenta y por correo, PR como autor y como revisor
    const before = gh.calls.length;
    await githubDayFor({ account: a, token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: gh.fetch, dataDir });
    expect(gh.calls.length).toBe(before);
    // Cambiar los correos invalida lo guardado.
    await githubDayFor({ account: { ...a, extraEmails: [] }, token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: gh.fetch, dataDir });
    expect(gh.calls.length).toBeGreaterThan(before);
    // En la caché no hay tokens.
    const { readdir } = await import("node:fs/promises");
    const dir = path.join(dataDir, "cache", "github");
    for (const f of await readdir(dir, { recursive: true })) if (f.endsWith(".json")) expect(await readFile(path.join(dir, f), "utf8")).not.toMatch(/ghp_|github_pat_|gho_/);
  });

  it("si GitHub pide esperar, lo dice con los minutos; si el token no sirve, también", async () => {
    await expect(githubDayFor({ account: account(), token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: createFakeGitHub({ token: "ghp_sintetico", rateAfter: 0 }).fetch, dataDir })).rejects.toThrow(GitHubRateError);
    await expect(githubDayFor({ account: account(), token: "ghp_malo", dateYmd: "2026-11-25", timeZone: TZ, fetchImpl: createFakeGitHub({ token: "ghp_sintetico" }).fetch, dataDir })).rejects.toThrow(/no aceptó el token/);
  });
});

describe("«Conectar con GitHub» (acceso por dispositivo)", () => {
  it("pide ver todo lo de la cuenta (público, privado y organizaciones); maneja espera, «más despacio», vencimiento y rechazo", async () => {
    expect(DEVICE_SCOPES).toBe("repo read:org read:user user:email");
    const gh = createFakeGitHub({ device: ["pending", "slow_down", "ok"] });
    const s = await startDeviceFlow({ host: "github.com", clientId: "id-sintetico", fetchImpl: gh.fetch });
    expect(gh.deviceScopes).toEqual([DEVICE_SCOPES]);
    expect(s).toMatchObject({ code: "ABCD-1234", url: "https://github.com/login/device", interval: 5 });
    const poll = () => pollDeviceFlow({ host: "github.com", clientId: "id-sintetico", device: s.device, fetchImpl: gh.fetch });
    expect(await poll()).toEqual({ pending: true, slowDown: false });
    expect(await poll()).toEqual({ pending: true, slowDown: true, interval: 10 });
    expect(await poll()).toEqual({ token: "gho_tokensintetico" });
    await expect(pollDeviceFlow({ host: "github.com", clientId: "x", device: "y", fetchImpl: createFakeGitHub({ device: ["expired"] }).fetch })).rejects.toThrow(/venció/);
    await expect(pollDeviceFlow({ host: "github.com", clientId: "x", device: "y", fetchImpl: createFakeGitHub({ device: ["denied"] }).fetch })).rejects.toThrow(/Se canceló/);
  });
});

describe("solo lectura, sin importar los permisos del token", () => {
  // Un token simulado con todos los permisos: aun así nada que no sea leer sale de Linky.
  const all = () => createFakeGitHub({ token: "ghp_todoslospermisos", scopes: "repo, admin:org, delete_repo, workflow, write:packages, admin:repo_hook, user" });

  it("POST, PATCH, PUT y DELETE a la API se bloquean antes de salir", async () => {
    const gh = all();
    const client = createGitHubClient({ host: "github.com", token: "ghp_todoslospermisos", fetchImpl: gh.fetch });
    for (const [method, route] of [["POST", "/repos/equipo-demo/tablero/issues"], ["PATCH", "/repos/equipo-demo/tablero"], ["PUT", "/repos/equipo-demo/tablero/contents/a.txt"], ["DELETE", "/repos/equipo-demo/tablero"], ["POST", "/user/repos"]] as const) {
      await expect(client.request(method, route, { title: "x" })).rejects.toThrow(GitHubWriteBlocked);
    }
    expect(gh.calls).toEqual([]);
    // Leer sí sale.
    expect((await client.ok("/user")).status).toBe(200);
    expect(gh.calls).toEqual(["GET /user"]);
  });

  it("el candado también está en el fetch: aunque alguien lo llame directo, no sale", async () => {
    const gh = all();
    const f = readOnlyFetch(gh.fetch);
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) await expect(f("https://api.github.com/repos/equipo-demo/tablero/git/refs", { method, body: "{}" })).rejects.toThrow(GitHubWriteBlocked);
    await expect(f(new Request("https://api.github.com/user/repos", { method: "POST", body: "{}" }))).rejects.toThrow(GitHubWriteBlocked);
    // Los pasos del acceso por dispositivo son los únicos POST, y solo en github.com (o el servidor de Enterprise), no en la API.
    expect(() => assertGitHubReadOnly("https://github.com/login/device/code", { method: "POST" })).not.toThrow();
    expect(() => assertGitHubReadOnly("https://github.empresa-demo.com/login/oauth/access_token", { method: "POST" })).not.toThrow();
    expect(() => assertGitHubReadOnly("https://api.github.com/login/device/code", { method: "POST" })).toThrow(GitHubWriteBlocked);
    expect(() => assertGitHubReadOnly("https://github.com/login/device/code?x=1", { method: "POST" })).toThrow(GitHubWriteBlocked);
    expect(gh.calls).toEqual([]);
  });

  it("GraphQL: solo consultas; mutation y subscription se rechazan antes de enviarse", () => {
    const gql = (query: string) => () => assertGitHubReadOnly("https://api.github.com/graphql", { method: "POST", body: JSON.stringify({ query }) });
    expect(gql("query { viewer { login } }")).not.toThrow();
    expect(gql("{ viewer { login } }")).not.toThrow();
    expect(gql('mutation { addStar(input: {starrableId: "x"}) { clientMutationId } }')).toThrow(GitHubWriteBlocked);
    expect(gql("  MUTATION { deleteRepository }")).toThrow(GitHubWriteBlocked);
    expect(gql("subscription { x }")).toThrow(GitHubWriteBlocked);
    expect(gql("")).toThrow(GitHubWriteBlocked);
    expect(() => assertGitHubReadOnly("https://api.github.com/graphql", { method: "POST", body: "no es json" })).toThrow(GitHubWriteBlocked);
  });
});

describe("límites de la API y ETag", () => {
  const headers = (h: Record<string, string>) => ({ "content-type": "application/json", ...h });
  it("espera lo que pide GitHub (retry-after, límite secundario y reset cercano) y reintenta; si pide demasiado, lo dice", async () => {
    const waits: number[] = [];
    let n = 0;
    const steps = [
      () => new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit" }), { status: 403, headers: headers({ "retry-after": "7" }) }),
      () => new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit" }), { status: 403, headers: headers({}) }),
      () => new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status: 429, headers: headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(1_000 + 30) }) }),
      () => new Response(JSON.stringify({ login: "persona-demo" }), { status: 200, headers: headers({}) }),
    ];
    const client = createGitHubClient({ host: "github.com", token: "t", fetchImpl: (async () => steps[n++]()) as typeof fetch, sleep: async (ms) => void waits.push(ms), now: () => 1_000_000 });
    expect((await client.ok("/user")).json).toEqual({ login: "persona-demo" });
    expect(waits).toEqual([7_000, 60_000, 30_000]);
    const far = createGitHubClient({ host: "github.com", token: "t", fetchImpl: (async () => new Response("{}", { status: 403, headers: headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(1_000 + 1800) }) })) as typeof fetch, sleep: async () => undefined, now: () => 1_000_000 });
    await expect(far.ok("/user")).rejects.toThrow(/en 30 minutos/);
  });

  it("repite consultas con If-None-Match: un 304 no gasta cuota y devuelve lo guardado, sin el token en disco", async () => {
    const seen: Array<string | null> = [];
    const f = (async (_u: string, init?: RequestInit) => {
      const inm = new Headers(init?.headers).get("if-none-match");
      seen.push(inm);
      return inm === '"v1"' ? new Response(null, { status: 304 }) : new Response(JSON.stringify([{ id: 1 }]), { status: 200, headers: headers({ etag: '"v1"' }) });
    }) as typeof fetch;
    const etagDir = path.join(dataDir, "etag");
    const client = createGitHubClient({ host: "github.com", token: "ghp_secretodeprueba", fetchImpl: f, etagDir });
    expect((await client.get("/users/persona-demo/events")).json).toEqual([{ id: 1 }]);
    expect((await client.get("/users/persona-demo/events")).json).toEqual([{ id: 1 }]);
    expect(seen).toEqual([null, '"v1"']);
    const { readdir } = await import("node:fs/promises");
    for (const name of await readdir(etagDir)) expect(await readFile(path.join(etagDir, name), "utf8")).not.toContain("ghp_secretodeprueba");
  });

  it("sin topes propios: sigue las páginas hasta que GitHub termina", async () => {
    const many = Array.from({ length: 230 }, (_, i) => ({ sha: (i + 1).toString(16).padStart(40, "0"), message: `commit ${i}`, date: at("10:00"), repo: "equipo-demo/tablero" }));
    const pages: number[] = [];
    const base = createFakeGitHub({ token: "ghp_sintetico", searchCommits: many });
    const paged = (async (input: string, init?: RequestInit) => {
      const u = new URL(input);
      if (u.pathname === "/search/commits") {
        const page = Number(u.searchParams.get("page") ?? 1);
        pages.push(page);
        const r = await base.fetch(input, init);
        const j = (await r.json()) as { items: unknown[] };
        return new Response(JSON.stringify({ ...j, items: j.items.slice((page - 1) * 100, page * 100) }), { status: 200, headers: headers({}) });
      }
      return base.fetch(input, init);
    }) as typeof fetch;
    const r = await githubDayFor({ account: account(), token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: paged, dataDir });
    expect(pages).toEqual([1, 2, 3]);
    expect(r.commits).toHaveLength(230);
  });

  it("con un token que no ve lo privado ni los correos, lo dice sin fallar", async () => {
    const me = await describeToken({ host: "github.com", token: "ghp_corto", fetchImpl: createFakeGitHub({ token: "ghp_corto", scopes: "read:user", noEmails: true }).fetch });
    expect(me.privados).toBe("no");
    expect(me.limites).toEqual(["este token no ve repos privados", "este token no deja leer tus correos", "este token no ve tus organizaciones"]);
  });
});

describe("unido con Azure Repos y las carpetas locales", () => {
  it("el mismo commit de un repo local y de GitHub sale una vez, con las Tasks de las dos fuentes", async () => {
    const repo = path.join(dataDir, "repo");
    await mkdir(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: at("09:30"), GIT_COMMITTER_DATE: at("09:30") } }).trim();
    git("init", "-q");
    git("config", "user.email", "persona.demo@example.com");
    git("config", "user.name", "Persona Demo");
    await writeFile(path.join(repo, "a.txt"), "hola");
    git("add", ".");
    git("commit", "-q", "-m", "feat: espejo AB#4102");
    const mirrored = git("rev-parse", "HEAD");
    await writeFile(path.join(dataDir, "dev.json"), JSON.stringify({ version: 1, repos: [repo], authorEmails: ["persona.demo@example.com"] }));
    await saveGitHubAccounts([account()], dataDir);
    await saveGitHubToken(await openSecretStore("session"), account(), "ghp_sintetico");
    const gh = createFakeGitHub({ token: "ghp_sintetico", searchCommits: [{ sha: mirrored, message: "feat: espejo AB#4102 (#4105)", date: at("09:30"), repo: "equipo-demo/espejo" }, { sha: sha("f"), message: "otro AB#4103", date: at("11:00"), repo: "equipo-demo/espejo" }] });
    const r = (await devDay(DAY, dataDir, { known: [4105], fetchImpl: gh.fetch }))!;
    expect(r.errores).toEqual([]);
    expect(r.commits.filter((c) => c.sha === mirrored)).toHaveLength(1);
    expect(r.commits.find((c) => c.sha === mirrored)!.workItems.sort()).toEqual([4102, 4105]);
    expect(r.commits.map((c) => c.sha)).toContain(sha("f"));
    const shown = devView(r, [4103]);
    expect(shown.commits.find((c) => c.commit === sha("f").slice(0, 8))).toMatchObject({ fuente: "github", tasks: [4103] });
  }, 60_000);

  it("sin el token de una cuenta lo dice y lo demás sigue", async () => {
    await saveGitHubAccounts([account()], dataDir);
    const r = (await devDay(DAY, dataDir, { fetchImpl: createFakeGitHub().fetch }))!;
    expect(r.errores.join(" ")).toMatch(/GitHub persona-demo: .*github connect/);
  });
});
