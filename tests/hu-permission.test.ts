/**
 * «Puedo crear HU» por proyecto (azure/huPermission.ts y scope.ts): la comprobación en Azure no crea nada, dice por qué
 * no se puede, y con el permiso activo un usuario crea y clona sus HU en ese proyecto (y solo ahí). Si Azure luego niega
 * crear la HU, la salida lo dice para quitar el permiso. Todo contra el doble HTTP: ninguna prueba llama a Azure.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeAzure, DEMO_ORG, DEMO_OTHER, DEMO_PROJECT } from "../agent/lib/azure/fakeHttp.js";
import { checkHuCreate, grantHu, isHuDenied, loadHuGrants, revokeHu } from "../agent/lib/azure/huPermission.js";
import { previewManage, type Action } from "../agent/lib/azure/manage.js";
import { applyManage } from "../agent/lib/azure/manageApply.js";
import { canCreateHu, parseScope, setLocalHuProjects, setWriteScope, writeProblem, type WriteScope } from "../agent/lib/azure/scope.js";
import { runCli } from "../agent/lib/mcp/server.js";
import { TOOLS } from "../agent/lib/mcp/tools.js";
import { tempDir } from "./support/tempDir.js";

const auth = { pat: "doble" };
const TODAY = "2026-11-24";
const HERE = { organizationUrl: DEMO_ORG, project: DEMO_PROJECT };
const USUARIO: WriteScope = { role: "usuario", team: [] };
const CON_HU: WriteScope = { role: "usuario", team: [], huProjects: [{ organizationUrl: "https://dev.azure.com/ejemploorg", project: "proyecto demo" }] };

afterEach(() => {
  setWriteScope(undefined);
  setLocalHuProjects([]);
});

function fake() {
  const az = createFakeAzure({ iterations: [{ name: "Sprint 12", start: "2026-11-16", finish: "2026-12-04" }, { name: "Sprint 13", start: "2026-12-07", finish: "2026-12-18" }] });
  Object.assign(az.items.get(4100)!.fields, { "System.AssignedTo": { displayName: "Persona Demo", uniqueName: "persona.demo@ejemplo.com" } });
  return az;
}

describe("comprobar en Azure sin crear nada", () => {
  it("con permiso: valida con validateOnly, el título y el área de sus HU, y no queda nada en Azure", async () => {
    const az = fake();
    const before = az.items.size;
    const r = await checkHuCreate({ ...HERE, auth, fetchImpl: az.fetch, title: "Comprobación de permiso x1" });
    expect(r).toMatchObject({ puede: true, motivo: "permitido", tipo: "User Story", proyecto: DEMO_PROJECT });
    const sent = az.requests.find((q) => q.method === "POST" && /workitems\/\$/.test(q.path))!;
    expect(sent.url).toMatch(/validateOnly=true/);
    expect(sent.body).toEqual(expect.arrayContaining([{ op: "add", path: "/fields/System.Title", value: "Comprobación de permiso x1" }, { op: "add", path: "/fields/System.AreaPath", value: az.items.get(4100)!.fields["System.AreaPath"] }]));
    expect(az.items.size).toBe(before);
    expect(az.writes()).toEqual([]);
  });

  it("sin permiso, un campo obligatorio que no se pudo llenar, el token o el proyecto: dice por qué y no activa", async () => {
    const az = fake();
    az.denyHu();
    expect(await checkHuCreate({ ...HERE, auth, fetchImpl: az.fetch })).toMatchObject({ puede: false, motivo: "sin_permiso" });
    const rule = (async (input: RequestInfo | URL, init?: RequestInit) =>
      /validateOnly=true/.test(String(input)) ? new Response(JSON.stringify({ message: "TF401320: Rule Error for field Centro de Costo. Error code: Required, InvalidEmpty." }), { status: 400 }) : fake().fetch(input, init)) as typeof fetch;
    expect(await checkHuCreate({ ...HERE, auth, fetchImpl: rule })).toMatchObject({ puede: false, motivo: "campo_obligatorio", campos: ["Centro de Costo"], detalle: expect.stringMatching(/exige Centro de Costo al crear/), azure: expect.stringMatching(/Rule Error/) });
    const expired = (async () => new Response("", { status: 401 })) as typeof fetch;
    expect(await checkHuCreate({ ...HERE, auth, fetchImpl: expired })).toMatchObject({ puede: false, motivo: "token" });
    expect(await checkHuCreate({ organizationUrl: DEMO_ORG, project: "No existe", auth, fetchImpl: fake().fetch })).toMatchObject({ puede: false, motivo: "proyecto" });
  });

  it("reconoce cuando Azure niega por permisos y no por otra cosa", () => {
    expect(isHuDenied("createWorkItem HTTP 403: TF237111: The current user does not have permissions to save work items")).toBe(true);
    expect(isHuDenied("HTTP 400: TF401320: Rule Error for field Title")).toBe(false);
  });
});

describe("el permiso por proyecto", () => {
  it("un usuario crea HU solo donde lo tiene activo; líder y admin por su rol; llega en LINKY_ACCESS", () => {
    expect(canCreateHu(USUARIO, {}, HERE)).toBe(false);
    expect(canCreateHu(CON_HU, {}, HERE)).toBe(true);
    expect(canCreateHu(CON_HU, {}, { organizationUrl: DEMO_ORG, project: DEMO_OTHER })).toBe(false);
    expect(canCreateHu(CON_HU, {}, { organizationUrl: "https://dev.azure.com/OtraOrg", project: DEMO_PROJECT })).toBe(false);
    expect(canCreateHu({ role: "lider", team: [] }, {}, HERE)).toBe(true);
    const patch = [{ op: "add", path: "/fields/System.Title", value: "HU" }];
    expect(writeProblem(USUARIO, {}, { kind: "create", type: "User Story", patch, where: HERE })).toMatch(/tu líder/);
    expect(writeProblem(CON_HU, {}, { kind: "create", type: "User Story", patch, where: HERE })).toBeNull();
    expect(parseScope(JSON.stringify({ role: "usuario", huProjects: [HERE, { organizationUrl: "", project: "x" }, "basura"] }))?.huProjects).toEqual([HERE]);
  });

  it("CLI local sin rol: lo que activó en ~/.linky cuenta aunque su perfil diga que las HU las crea el líder", async () => {
    const dataDir = await tempDir("linky-hu-");
    await grantHu(HERE, dataDir);
    expect(canCreateHu(null, { huCreation: "leader_or_third_party_only" }, HERE)).toBe(true);
    expect(canCreateHu(null, { huCreation: "leader_or_third_party_only" }, { ...HERE, project: DEMO_OTHER })).toBe(false);
    expect(await revokeHu(HERE, dataDir)).toBe(true);
    expect(await loadHuGrants(dataDir)).toEqual([]);
    expect(canCreateHu(null, { huCreation: "leader_or_third_party_only" }, HERE)).toBe(false);
  });

  it("con el permiso, el usuario crea y clona sus HU en ese proyecto; en otro, se le pide al líder", async () => {
    setWriteScope(CON_HU);
    const az = fake();
    const dataDir = await tempDir("linky-hu-");
    const base = { organizationUrl: DEMO_ORG, auth, fetchImpl: az.fetch, scope: CON_HU, todayYmd: TODAY };
    const crear: Action = { accion: "crear_hu", titulo: "Tablero de canales", descripcion: "Qué se necesita." };
    const p = await previewManage([crear, { accion: "clonar", ids: [4100], sprint: "Sprint 13" }], { ...base, project: DEMO_PROJECT });
    expect(p.blockers).toEqual([]);
    const r = await applyManage(p, { approved: true, snapshot: p.snapshotHash }, { auth, scope: CON_HU, fetchImpl: az.fetch, dataDir });
    expect(r.ok).toBe(true);
    expect(r.resultados.map((x) => az.items.get(x.id!)!.fields["System.WorkItemType"])).toEqual(["User Story", "User Story"]);
    const otro = await previewManage([crear], { ...base, project: DEMO_OTHER });
    expect(otro.blockers[0]).toMatch(/le corresponde a tu líder.*Puedo crear HU/);
  });

  it("si Azure luego niega crear la HU, no se escribe y la salida pide quitar el permiso de ese proyecto", async () => {
    setWriteScope(CON_HU);
    const az = fake();
    const dataDir = await tempDir("linky-hu-");
    const p = await previewManage([{ accion: "crear_hu", titulo: "Otra HU", descripcion: "Texto." }], { organizationUrl: DEMO_ORG, auth, fetchImpl: az.fetch, scope: CON_HU, todayYmd: TODAY, project: DEMO_PROJECT });
    az.denyHu();
    const r = await applyManage(p, { approved: true, snapshot: p.snapshotHash }, { auth, scope: CON_HU, fetchImpl: az.fetch, dataDir });
    expect(r.ok).toBe(false);
    expect(r.permisoHuRetirado).toEqual({ organizacion: DEMO_ORG, proyecto: DEMO_PROJECT });
    expect(r.resultados[0].detalle).toMatch(/pídesela a tu líder/);
  });
});

describe("CLI y MCP", () => {
  it("azure hu-permission: --on comprueba y activa, sin opción muestra dónde está, --off lo quita; la herramienta MCP pasa la acción", async () => {
    const dir = await tempDir("linky-hu-cli-");
    const env = { LINKY_DATA_DIR: dir, LINKY_SECRET_BACKEND: "session", LINKY_SECRET_ACTOR: "cli" };
    const run = async (...args: string[]) => JSON.parse((await runCli(["azure", "hu-permission", "--mock", ...args], 60_000, { env })).stdout) as Record<string, unknown>;
    expect(await run("--on")).toMatchObject({ puede: true, activo: true, proyecto: DEMO_PROJECT, mensaje: expect.stringMatching(/No se creó nada/) });
    expect(JSON.parse(readFileSync(path.join(dir, "hu-permission.json"), "utf8")).proyectos).toHaveLength(1);
    expect(await run()).toMatchObject({ activo: true, proyectos: [{ proyecto: DEMO_PROJECT }] });
    expect(await run("--off")).toMatchObject({ activo: false, mensaje: expect.stringMatching(/Quitado/) });
    expect(existsSync(path.join(dir, "hu-permission.json"))).toBe(true);
    expect((await run()).proyectos).toEqual([]);
    const tool = TOOLS.find((t) => t.name === "azure_hu_permission")!;
    expect(tool.toArgs({ action: "activar", project: "Datos" })).toEqual(["azure", "hu-permission", "--on", "--project=Datos"]);
    expect(tool.toArgs({ action: "quitar", project: "Datos", org: "Contoso" })).toEqual(["azure", "hu-permission", "--off", "--project=Datos", "--org=Contoso"]);
    expect(tool.toArgs({})).toEqual(["azure", "hu-permission"]);
  }, 120_000);
});
