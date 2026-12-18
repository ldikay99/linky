/**
 * Evidencia de desarrollo: qué repos cuentan (los personales no se leen ni se muestran), y `dev day` rápido: GitHub y Azure a la
 * vez, consultas en paralelo con tope, lo que no cambia guardado y una organización caída dicha sin esperarla. Todo simulado.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { devDay, devView } from "../agent/lib/cli/devCmd.js";
import { registerAzureOrg, saveOrgPat } from "../agent/lib/azure/orgs.js";
import { changeEvidence, countsAsEvidence, repoKey, repoMatches } from "../agent/lib/dev/evidence.js";
import { dayCacheMs, githubDayFor, saveGitHubAccounts, saveGitHubToken, type GitHubAccount } from "../agent/lib/dev/github.js";
import { createFakeGitHub } from "../agent/lib/dev/githubFake.js";
import { clearSessionSecretsForTests, openSecretStore } from "../agent/lib/security/secretStore.js";
import { tempDir } from "./support/tempDir.js";

const TZ = "America/Bogota";
const DAY = "2026-11-24";
const at = (hhmm: string) => new Date(`${DAY}T${hhmm}:00-05:00`).toISOString();
const sha = (c: string) => c.repeat(40);
const account = (): GitHubAccount => ({ host: "github.com", login: "persona-demo", id: 1001, emails: ["persona.demo@example.com"], extraEmails: [], connectedAt: at("08:00") });

/** Un día con trabajo en dos repos de trabajo y uno personal, cada uno con pushes que piden la comparación. */
function day(pushes = 3) {
  const repos = ["equipo-demo/tablero", "persona-demo/Vera", "persona-demo/juego-personal"];
  const events = repos.flatMap((repo, r) =>
    Array.from({ length: pushes }, (_, i) => ({ type: "PushEvent", created_at: at(`1${r}:${String(10 + i).padStart(2, "0")}`), public: true, repo: { name: repo }, payload: { ref: "refs/heads/main", before: `b${r}${i}`.padEnd(40, "0"), head: `c${r}${i}`.padEnd(40, "0") } })),
  );
  const compare = Object.fromEntries(
    repos.flatMap((repo, r) => Array.from({ length: pushes }, (_, i) => [`${repo}:${`b${r}${i}`.padEnd(40, "0")}...${`c${r}${i}`.padEnd(40, "0")}`, [{ sha: `${r}${i}`.padEnd(40, "f"), message: `trabajo ${repo} ${i}`, email: "persona.demo@example.com", date: at("10:00") }]])),
  );
  return createFakeGitHub({
    token: "ghp_sintetico",
    searchCommits: [
      { sha: sha("a"), message: "feat: tablero", date: at("09:00"), repo: "equipo-demo/tablero" },
      { sha: sha("b"), message: "juego: nivel 2", date: at("20:00"), repo: "persona-demo/juego-personal" },
    ],
    events: events as never,
    compare,
    prs: { author: [{ number: 9, title: "nivel 3", html_url: "https://github.com/persona-demo/juego-personal/pull/9", state: "open", created_at: at("21:00"), repository_url: "https://api.github.com/repos/persona-demo/juego-personal" }] },
  });
}

/** Lleva la cuenta de cuántas consultas van a la vez. */
function counting(f: typeof fetch, ms = 15) {
  let now = 0;
  const seen = { max: 0, paths: [] as string[] };
  const wrapped = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    now++;
    seen.max = Math.max(seen.max, now);
    seen.paths.push(new URL(String(input)).pathname);
    await new Promise((r) => setTimeout(r, ms));
    try {
      return await f(input, init);
    } finally {
      now--;
    }
  }) as typeof fetch;
  return { fetch: wrapped, seen };
}

let dataDir: string;
beforeEach(async () => {
  dataDir = await tempDir("linky-evidencia-");
  process.env.LINKY_SECRET_BACKEND = "session";
  clearSessionSecretsForTests();
});
afterEach(() => clearSessionSecretsForTests());

async function withGitHub(rules: { noEvidence?: string[]; onlyEvidence?: string[] } = {}) {
  await writeFile(path.join(dataDir, "dev.json"), JSON.stringify({ version: 1, repos: [], authorEmails: [], ...rules }));
  await saveGitHubAccounts([account()], dataDir);
  await saveGitHubToken(await openSecretStore("session"), account(), "ghp_sintetico");
}

describe("qué repos cuentan como evidencia", () => {
  it("un repo se nombra como sea: dueño/nombre, nombre o dirección, sin importar mayúsculas", () => {
    expect(repoKey("https://github.com/Persona-Demo/Vera.git")).toBe("persona-demo/vera");
    expect(repoKey("https://dev.azure.com/Org/Proyecto%20Uno/_git/ms-radicacion")).toBe("ms-radicacion");
    expect(repoKey("github.tu-empresa.com/equipo/api")).toBe("equipo/api");
    expect(repoMatches("vera", "persona-demo/Vera")).toBe(true);
    expect(repoMatches("persona-demo/vera", "persona-demo/Vera")).toBe(true);
    expect(repoMatches("otra/vera", "persona-demo/Vera")).toBe(false);
    expect(repoMatches("linky", "persona-demo/linky-docs")).toBe(false);
  });

  it("«solo estos» acota GitHub; los repos vinculados de Azure siguen contando salvo que se marquen; se cambia sin repetir", () => {
    let rules = changeEvidence({ noEvidence: [], onlyEvidence: [] }, { only: ["radicacion-asistida, Vera; linky"] });
    expect(rules.onlyEvidence).toEqual(["radicacion-asistida", "Vera", "linky"]);
    expect(countsAsEvidence(rules, "persona-demo/vera")).toBe(true);
    expect(countsAsEvidence(rules, "persona-demo/Rayo")).toBe(false);
    expect(countsAsEvidence(rules, "ms-radicacion-ia-tutelas", { linked: true })).toBe(true);
    rules = changeEvidence(rules, { exclude: ["https://github.com/persona-demo/linky", "bizzcut"] });
    expect(rules).toEqual({ onlyEvidence: ["radicacion-asistida", "Vera"], noEvidence: ["https://github.com/persona-demo/linky", "bizzcut"] });
    expect(countsAsEvidence(rules, "bizzcut", { linked: true })).toBe(false);
    rules = changeEvidence(rules, { include: ["Linky"] });
    expect(rules).toEqual({ onlyEvidence: ["radicacion-asistida", "Vera", "Linky"], noEvidence: ["bizzcut"] });
    expect(changeEvidence(rules, { all: true })).toEqual({ noEvidence: [], onlyEvidence: [] });
  });

  it("dev day: lo personal no se pide a GitHub ni se muestra, y la respuesta dice que hay una regla", async () => {
    await withGitHub({ noEvidence: ["juego-personal"] });
    const gh = day();
    const r = (await devDay(DAY, dataDir, { fetchImpl: gh.fetch }))!;
    expect(r.commits.map((c) => c.repo)).not.toContain("persona-demo/juego-personal");
    expect(new Set(r.commits.map((c) => c.repo))).toEqual(new Set(["equipo-demo/tablero", "persona-demo/Vera"]));
    expect(r.prs).toEqual([]);
    expect(gh.calls.filter((c) => c.includes("juego-personal"))).toEqual([]);
    expect(devView(r).evidencia).toMatch(/los demás no se leen ni se muestran/);
  });

  it("con «solo estos» pasa lo mismo, y cambiar la regla no reutiliza el día guardado con la anterior", async () => {
    await withGitHub({ onlyEvidence: ["tablero"] });
    const gh = day();
    expect(new Set((await devDay(DAY, dataDir, { fetchImpl: gh.fetch }))!.commits.map((c) => c.repo))).toEqual(new Set(["equipo-demo/tablero"]));
    await withGitHub({ onlyEvidence: ["tablero", "vera"] });
    expect(new Set((await devDay(DAY, dataDir, { fetchImpl: gh.fetch }))!.commits.map((c) => c.repo))).toEqual(new Set(["equipo-demo/tablero", "persona-demo/Vera"]));
  });
});

describe("dev day rápido", () => {
  it("GitHub: las comparaciones van en paralelo con tope, y lo que no cambia no se vuelve a pedir", async () => {
    const gh = day(4);
    const c = counting(gh.fetch);
    const r = await githubDayFor({ account: account(), token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: c.fetch, dataDir, now: () => Date.parse("2026-11-24T20:00:00Z") });
    expect(r.commits).toHaveLength(14); // 12 por comparación y 2 de la búsqueda
    expect(c.seen.max).toBeGreaterThan(3);
    expect(c.seen.max).toBeLessThanOrEqual(8);
    // Hoy la caché del día dura 5 minutos; pasado ese tiempo se pregunta de nuevo, pero no las comparaciones.
    const later = counting(gh.fetch);
    await githubDayFor({ account: account(), token: "ghp_sintetico", dateYmd: DAY, timeZone: TZ, fetchImpl: later.fetch, dataDir, now: () => Date.parse("2026-11-24T21:00:00Z") });
    expect(later.seen.paths.some((p) => p.includes("/compare/"))).toBe(false);
    expect(later.seen.paths.some((p) => p.includes("/events"))).toBe(true);
  });

  it("un día cerrado hace más de dos días no se vuelve a pedir; hoy dura 5 minutos y los dos siguientes, una hora", () => {
    const now = Date.parse("2026-11-24T20:00:00Z");
    expect(dayCacheMs("2026-11-24", TZ, now)).toBe(5 * 60_000);
    expect(dayCacheMs("2026-11-23", TZ, now)).toBe(3_600_000);
    expect(dayCacheMs("2026-11-22", TZ, now)).toBe(3_600_000);
    expect(dayCacheMs("2026-11-20", TZ, now)).toBe(Number.POSITIVE_INFINITY);
  });

  it("una organización de Azure que no responde se dice en poco tiempo y GitHub llega igual", async () => {
    await withGitHub();
    const org = "https://dev.azure.com/OrgCaida";
    await registerAzureOrg({ organizationUrl: org, auth: "pat" }, { primary: true, dataDir });
    await saveOrgPat(await openSecretStore("session"), org, "pat-de-prueba");
    const cfg = { version: 1, repos: [], authorEmails: [], azure: [{ org, project: "P", id: "r1", name: "api", webUrl: `${org}/P/_git/api` }] };
    await writeFile(path.join(dataDir, "dev.json"), JSON.stringify(cfg));
    const hanging = ((_: unknown, init?: RequestInit) => new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as typeof fetch;
    const t0 = Date.now();
    const r = (await devDay(DAY, dataDir, { fetchImpl: day().fetch, azureFetch: hanging, waits: { probeMs: 150, readMs: 150, deadlineMs: 2_000 } }))!;
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(r.errores.join(" ")).toMatch(/OrgCaida/);
    expect(r.commits.length).toBeGreaterThan(0);
  });

  it("Azure: el día queda guardado; la segunda vez no se consulta la organización", async () => {
    const org = "https://dev.azure.com/OrgDemo";
    await registerAzureOrg({ organizationUrl: org, auth: "pat" }, { primary: true, dataDir });
    await saveOrgPat(await openSecretStore("session"), org, "pat-de-prueba");
    await writeFile(path.join(dataDir, "dev.json"), JSON.stringify({ version: 1, repos: [], authorEmails: [], azure: [{ org, project: "P", id: "r1", name: "api", webUrl: `${org}/P/_git/api` }] }));
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
    let calls = 0;
    const azure = (async (input: Parameters<typeof fetch>[0]) => {
      calls++;
      const p = decodeURIComponent(new URL(String(input)).pathname);
      if (p.endsWith("/_apis/connectionData")) return json({ authenticatedUser: { id: "yo", properties: { Account: { $value: "persona.demo@example.com" } } } });
      if (/\/pushes\/\d+$/.test(p)) return json({ commits: [{ commitId: sha("7"), comment: "feat: api AB#4102", author: { email: "persona.demo@example.com", date: at("10:00") } }] });
      if (p.endsWith("/pushes")) return json({ value: [{ pushId: 1, date: at("10:05") }] });
      if (p.endsWith("/pullrequests")) return json({ value: [] });
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const first = (await devDay(DAY, dataDir, { azureFetch: azure }))!;
    expect(first.commits.map((c) => c.sha)).toEqual([sha("7")]);
    const before = calls;
    const again = (await devDay(DAY, dataDir, { azureFetch: azure }))!;
    expect(again.commits.map((c) => c.sha)).toEqual([sha("7")]);
    expect(calls).toBe(before);
  });
});
