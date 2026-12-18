/**
 * Parámetros como los manda el asistente (o los escribe la persona): la organización por su nombre, fechas en palabras, ids con
 * «#», el proyecto por parte de su nombre y el repo sin proyecto. Se resuelven antes de llegar a Azure; lo que no se entiende
 * falla con el formato esperado.
 */
import { describe, expect, it } from "vitest";
import { normalizeOrgArgv, resolveOrgInput, type AzureOrgRegistry } from "../agent/lib/azure/orgs.js";
import { personCode, pickRepo, projectsOfRepo, resolveProjectName } from "../agent/lib/azure/explore.js";
import { dateFromWords, monthFromWords } from "../agent/lib/planning/dates.js";
import { normalizeParams, TOOLS } from "../agent/lib/mcp/tools.js";
import { argvHelpers, dateArg } from "../agent/lib/cli/args.js";
import { tempDir } from "./support/tempDir.js";

const reg: AzureOrgRegistry = {
  primary: "https://dev.azure.com/Contoso",
  orgs: [
    { organizationUrl: "https://dev.azure.com/Contoso", auth: "pat" },
    { organizationUrl: "https://fabrikam.visualstudio.com", auth: "pat", label: "Cliente" },
  ],
};
const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

describe("la organización por su nombre, su etiqueta o su dirección", () => {
  it("resuelve a la dirección registrada", () => {
    expect(resolveOrgInput("Contoso", reg)).toBe("https://dev.azure.com/Contoso");
    expect(resolveOrgInput("contoso", reg)).toBe("https://dev.azure.com/Contoso");
    expect(resolveOrgInput("dev.azure.com/contoso", reg)).toBe("https://dev.azure.com/Contoso");
    expect(resolveOrgInput("https://dev.azure.com/Contoso/004%20-%20Proyecto/_git/ms-api", reg)).toBe("https://dev.azure.com/Contoso");
    expect(resolveOrgInput("fabrikam", reg)).toBe("https://fabrikam.visualstudio.com");
    expect(resolveOrgInput("cliente", reg)).toBe("https://fabrikam.visualstudio.com");
    expect(resolveOrgInput("Otra", reg)).toBe("https://dev.azure.com/Otra");
    expect(resolveOrgInput("no es una org", reg)).toBe("no es una org");
  });

  it("el CLI recibe la dirección en --org, con o sin «=»", async () => {
    const dir = await tempDir("linky-params-");
    const a = ["node", "main", "azure", "code", "--org=Contoso"];
    await normalizeOrgArgv(a, dir);
    expect(a[4]).toMatch(/^--org=https:\/\/dev\.azure\.com\/Contoso$/i);
    const b = ["node", "main", "azure", "code", "--org", "dev.azure.com/Contoso"];
    await normalizeOrgArgv(b, dir);
    expect(b[5]).toMatch(/^https:\/\/dev\.azure\.com\/Contoso$/i);
  });
});

describe("fechas en palabras", () => {
  const viernes = "2026-12-18";
  it("hoy, ayer, anteayer, días de la semana, DD/MM/YYYY, con hora y «17 de diciembre»", () => {
    expect(dateFromWords("hoy", viernes)).toBe(viernes);
    expect(dateFromWords("Ayer", viernes)).toBe("2026-12-17");
    expect(dateFromWords("anteayer", viernes)).toBe("2026-12-16");
    expect(dateFromWords("el lunes", viernes)).toBe("2026-12-14");
    expect(dateFromWords("miércoles", viernes)).toBe("2026-12-16");
    expect(dateFromWords("viernes", viernes)).toBe(viernes);
    expect(dateFromWords("el viernes pasado", viernes)).toBe("2026-12-11");
    expect(dateFromWords("17/12/2026", viernes)).toBe("2026-12-17");
    expect(dateFromWords("2026-12-17T08:00:00-05:00", viernes)).toBe("2026-12-17");
    expect(dateFromWords("17 de diciembre", viernes)).toBe("2026-12-17");
    expect(dateFromWords("31/02/2026", viernes)).toBeNull();
    expect(dateFromWords("pronto", viernes)).toBeNull();
    expect(monthFromWords("este mes", viernes)).toBe("2026-12");
    expect(monthFromWords("el mes pasado", "2026-01-10")).toBe("2025-12");
    expect(monthFromWords("noviembre", viernes)).toBe("2026-11");
  });

  it("las herramientas las reciben ya como YYYY-MM-DD; lo que no se entiende falla diciendo el formato", () => {
    expect(tool("dev_day").toArgs({ date: "ayer" })).toEqual(["dev", "day", `--date=${dateFromWords("ayer", new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" }))}`]);
    expect(normalizeParams(tool("ripor_month"), { month: "este mes" }, "2026-12-18")).toEqual({ month: "2026-12" });
    expect(() => tool("dev_day").toArgs({ date: "pronto" })).toThrow(/formato/);
    expect(dateArg(argvHelpers(["--date", "ayer"]), new Date("2026-12-18T15:00:00Z"))).toBe("2026-12-17");
  });

  it("ids con «#», «AB#» o «HU» llegan como números", () => {
    expect(tool("azure_item").toArgs({ id: "#597892" })).toEqual(["azure", "item", "--id=597892"]);
    expect(normalizeParams(tool("azure_find"), { ids: "AB#1, #2 HU 3", hu: "HU 597892" })).toMatchObject({ ids: "1,2,3", hu: "597892" });
    expect(normalizeParams(tool("ripor_delete_preview"), { id: "abc-123" })).toEqual({ id: "abc-123" });
  });
});

describe("proyecto y repo por su nombre", () => {
  const ORG = "https://dev.azure.com/Contoso";
  const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
  const repos = [
    { id: "r1", name: "ms-radicacion-ia-tutelas", defaultBranch: "refs/heads/main", project: { name: "004 - PROYECTO SGDEA" } },
    { id: "r2", name: "ms-radicacion-ia-pqrd", defaultBranch: "refs/heads/develop", project: { name: "004 - PROYECTO SGDEA" } },
    { id: "r3", name: "web", project: { name: "006 - ANALITICA" } },
  ];
  const fake = (async (input: Parameters<typeof fetch>[0]) => {
    const u = new URL(String(input));
    const p = decodeURIComponent(u.pathname);
    if (p === "/Contoso/_apis/projects") return json({ value: [{ name: "004 - PROYECTO SGDEA" }, { name: "006 - ANALITICA" }, { name: "242 - DATOS" }] });
    if (p === "/Contoso/_apis/git/repositories") return json({ value: repos });
    if (p.endsWith("/_apis/connectionData")) return json({ authenticatedUser: { id: "yo", providerDisplayName: "Persona Demo", properties: { Account: { $value: "persona@example.co" } } } });
    const proj = /^\/Contoso\/([^/]+)\/_apis\/git\/(repositories|pullrequests)$/.exec(p);
    if (proj?.[2] === "repositories") return json({ value: repos.filter((r) => r.project.name === proj[1]) });
    if (proj?.[2] === "pullrequests")
      return json({ value: u.searchParams.get("searchCriteria.creatorId") ? [{ pullRequestId: 7, title: "tutelas", status: "active", creationDate: "2026-12-10T10:00:00Z", sourceRefName: "refs/heads/feature/tutelas", targetRefName: "refs/heads/release", repository: { id: "r1", name: "ms-radicacion-ia-tutelas" } }] : [] });
    if (/\/repositories\/r1\/pushes$/.test(p)) return json({ value: [{ date: "2026-12-15T10:00:00Z", refUpdates: [{ name: "refs/heads/feature/tutelas" }] }, { date: "2026-12-16T10:00:00Z", refUpdates: [{ name: "refs/heads/feature/tutelas" }, { name: "refs/tags/v1" }] }] });
    if (/\/repositories\/r1\/commits$/.test(p)) return json({ value: [] });
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const acc = { organizationUrl: ORG, auth: { pat: "x" }, fetchImpl: fake };

  it("el proyecto por parte única de su nombre; varias coincidencias se dicen", async () => {
    expect(await resolveProjectName(acc, "004")).toBe("004 - PROYECTO SGDEA");
    expect(await resolveProjectName(acc, "analitica")).toBe("006 - ANALITICA");
    await expect(resolveProjectName(acc, "0")).rejects.toThrow(/varios proyectos/);
    await expect(resolveProjectName(acc, "nada")).rejects.toThrow(/No hay un proyecto/);
  });

  it("el repo sin proyecto se busca en la organización; con repo, sus ramas, la principal y los destinos de sus PR", async () => {
    expect(pickRepo(repos, "TUTELAS").map((r) => r.id)).toEqual(["r1"]);
    expect(await projectsOfRepo(acc, "ms-radicacion-ia-tutelas")).toEqual(["004 - PROYECTO SGDEA"]);
    const r = await personCode({ ...acc, projects: ["004 - PROYECTO SGDEA"], dias: 30, repo: "ms-radicacion-ia-tutelas", scope: null });
    expect(r.repos).toEqual([{ repo: "ms-radicacion-ia-tutelas", proyecto: "004 - PROYECTO SGDEA", ramaPrincipal: "main", ramasDondeSubio: [{ rama: "feature/tutelas", pushes: 2, ultimo: "2026-12-16" }], destinosDeSusPr: ["release"] }]);
    expect(r.creados.map((p) => p.id)).toEqual([7]);
  });
});
