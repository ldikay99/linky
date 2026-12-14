import { describe, expect, it } from "vitest";
import { azureCommitsOn, findMyAzureRepos, listAzureRepos } from "../agent/lib/dev/azureRepos.js";

const ORG = "https://dev.azure.com/ExampleOrg";
const ME = "user-me";
const auth = { pat: "token-de-prueba" };

/**
 * Azure Repos falso: dos repos con cambios de la persona (uno en una rama que no es la principal), uno ajeno y uno
 * deshabilitado. Responde 429 si llegan más consultas simultáneas de las permitidas.
 */
function fakeRepos() {
  let inFlight = 0;
  let maxInFlight = 0;
  const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
  const repos = [
    { id: "r-api", name: "api-demo", project: { name: "Proyecto Demo" }, webUrl: `${ORG}/Proyecto%20Demo/_git/api-demo` },
    { id: "r-web", name: "web-demo", project: { name: "Proyecto Demo" }, webUrl: `${ORG}/Proyecto%20Demo/_git/web-demo` },
    { id: "r-otro", name: "de-otro-equipo", project: { name: "Otro" }, webUrl: `${ORG}/Otro/_git/de-otro-equipo` },
    { id: "r-off", name: "archivado", project: { name: "Otro" }, isDisabled: true },
  ];
  const pushes: Record<string, Array<{ pushId: number; date: string; commits: unknown[] }>> = {
    "r-api": [
      {
        pushId: 1,
        date: "2026-12-14T16:00:00Z",
        commits: [
          { commitId: "a".repeat(40), comment: "feat: filtro de fechas AB#123\n\ndetalle", author: { email: "persona@example.co", date: "2026-12-14T15:30:00Z" } },
          { commitId: "b".repeat(40), comment: "Merge branch 'main' into feature/x", author: { email: "persona@example.co", date: "2026-12-14T15:40:00Z" } },
          { commitId: "c".repeat(40), comment: "fix: ajeno", author: { email: "otra@example.co", date: "2026-12-14T15:45:00Z" } },
        ],
      },
    ],
    "r-web": [
      // Escrito el 14 (hora de Bogotá) y subido el 15: cuenta para el 14.
      { pushId: 2, date: "2026-12-15T14:00:00Z", commits: [{ commitId: "d".repeat(40), comment: "feat: rama feature/pantalla", author: { email: "PERSONA@example.co", date: "2026-12-14T22:00:00Z" } }] },
    ],
  };
  const fetchImpl = (async (input: string | URL) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    try {
      if (inFlight > 6) return new Response("demasiadas", { status: 429 });
      const url = new URL(String(input));
      const p = decodeURIComponent(url.pathname);
      if (p.endsWith("/_apis/connectionData")) return json({ authenticatedUser: { id: ME, properties: { Account: { $value: "persona@example.co" } } } });
      if (p === "/ExampleOrg/_apis/git/repositories") return json({ value: repos });
      const one = /\/_apis\/git\/repositories\/([^/]+)\/pushes\/(\d+)$/.exec(p);
      if (one) return json(pushes[one[1]]?.find((x) => x.pushId === Number(one[2])) ?? {});
      const list = /\/_apis\/git\/repositories\/([^/]+)\/pushes$/.exec(p);
      if (list) {
        expect(url.searchParams.get("searchCriteria.pusherId")).toBe(ME);
        const from = Date.parse(url.searchParams.get("searchCriteria.fromDate")!);
        const to = url.searchParams.get("searchCriteria.toDate");
        const value = (pushes[list[1]] ?? []).filter((x) => Date.parse(x.date) >= from && (!to || Date.parse(x.date) <= Date.parse(to))).map(({ pushId, date }) => ({ pushId, date }));
        return json({ value });
      }
      return new Response("no", { status: 404 });
    } finally {
      inFlight--;
    }
  }) as typeof fetch;
  return { fetchImpl, maxInFlight: () => maxInFlight };
}

describe("repos de Azure con el token (sin carpetas locales)", () => {
  it("lista los repos activos de la organización", async () => {
    const { fetchImpl } = fakeRepos();
    const all = await listAzureRepos({ organizationUrl: ORG, auth, fetchImpl });
    expect(all.map((r) => r.name)).toEqual(["de-otro-equipo", "api-demo", "web-demo"]);
    expect(all[1]).toMatchObject({ org: ORG, project: "Proyecto Demo", id: "r-api" });
  });

  it("encuentra los repos donde la persona subió cambios, sin pasar de 6 consultas a la vez", async () => {
    const { fetchImpl, maxInFlight } = fakeRepos();
    const now = Date.parse("2026-12-20T12:00:00Z");
    const real = Date.now;
    Date.now = () => now;
    try {
      const { all, mine } = await findMyAzureRepos({ organizationUrl: ORG, auth, fetchImpl, days: 60 });
      expect(all).toHaveLength(3);
      expect(mine.map((r) => r.name).sort()).toEqual(["api-demo", "web-demo"]);
      expect(maxInFlight()).toBeLessThanOrEqual(6);
    } finally {
      Date.now = real;
    }
  });

  it("commits del día de cualquier rama: sin merges ni commits ajenos, con enlace y Tasks", async () => {
    const { fetchImpl } = fakeRepos();
    const repos = (await listAzureRepos({ organizationUrl: ORG, auth, fetchImpl })).filter((r) => r.id !== "r-otro");
    const commits = await azureCommitsOn({ organizationUrl: ORG, auth, fetchImpl, repos, dateYmd: "2026-12-14", timeZone: "America/Bogota" });
    expect(commits.map((c) => [c.repo, c.short, c.message])).toEqual([
      ["api-demo", "aaaaaaa", "feat: filtro de fechas AB#123"],
      ["web-demo", "ddddddd", "feat: rama feature/pantalla"],
    ]);
    expect(commits[0].workItems).toEqual([123]);
    expect(commits[0].url).toBe(`${ORG}/Proyecto%20Demo/_git/api-demo/commit/${"a".repeat(40)}`);
  });

  it("otro día sin cambios: nada", async () => {
    const { fetchImpl } = fakeRepos();
    const repos = await listAzureRepos({ organizationUrl: ORG, auth, fetchImpl });
    expect(await azureCommitsOn({ organizationUrl: ORG, auth, fetchImpl, repos, dateYmd: "2026-12-10", timeZone: "America/Bogota" })).toEqual([]);
  });
});
