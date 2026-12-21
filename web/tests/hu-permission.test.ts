/**
 * «Puedo crear HU» en la web: la persona lo activa (Linky lo comprueba en Azure sin crear nada), su líder a su equipo y un
 * admin a cualquiera; sin Azure conectado queda pendiente; llega al CLI en LINKY_ACCESS y, si Azure luego niega crear la
 * HU, se quita solo. El CLI corre de verdad contra el doble de Azure (LINKY_AZURE_MODE=mock); con LINKY_AZURE_MOCK_HU=denegado
 * el doble niega crear HU.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { accessEnv } from "../server/linky/access.js";
import { checkPending, createsHu } from "../server/linky/huPermission.js";
import { askReason } from "../server/linky/permissions.js";
import { buildToolSet, cardFor, pairsOf, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import type { AzureApplied, AzureProposal, HuPermissionChange, HuPermissionView } from "../shared/protocol.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const DEMO = "Proyecto Demo";
/** Quién tiene Azure (el doble) y a quién Azure le niega crear HU. */
const sinAzure = new Set<string>();
const denegado = new Set<string>();
const mock = (base: Workspaces): Workspaces => ({
  ...base,
  forUser: (u) => {
    const ws = base.forUser(u);
    const { LINKY_AZURE_MODE: _m, LINKY_AZURE_MOCK_HU: _h, ...env } = ws.env;
    return Object.assign(ws, { env: { ...env, ...(sinAzure.has(u.id) ? {} : { LINKY_AZURE_MODE: "mock" }), ...(denegado.has(u.id) ? { LINKY_AZURE_MOCK_HU: "denegado" } : {}) } });
  },
});

describe.each(BACKENDS)("«Puedo crear HU» en %s", (backend) => {
  async function area() {
    sinAzure.clear();
    denegado.clear();
    const a = await makeApp(backend, "multi", {}, FAST, false, { workspaces: mock });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "davis@empresa.co", "Davis Díaz", "203.0.113.41", { role: "lider", teamTag: "DAVIS DIAZ" });
    const ana = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.42", { leaderId: lider.user.id });
    const luis = await addMember(a, admin, "luis@empresa.co", "Luis Gómez", "203.0.113.43");
    return { a, admin, lider, ana, luis };
  }
  const view = async (b: { req: (m: string, u: string, body?: unknown) => Promise<{ body: unknown }> }) => (await b.req("GET", "/api/azure/hu-permission")).body as HuPermissionView;
  const huAction = { accion: "crear_hu", sprint: "Sprint 12", titulo: "Tablero de solicitudes por canal", descripcion: "Las personas del área necesitan ver el estado de cada solicitud." };

  it("la persona lo activa: Azure lo permite sin crear nada, crea sus HU en ese proyecto y, si Azure luego lo niega, se quita solo", async () => {
    const { a, ana } = await area();
    expect(await view(ana.browser)).toEqual({ porRol: false, proyectos: [] });
    expect((await ana.browser.req("POST", "/api/azure/changes", { acciones: [huAction] })).body).toMatchObject({ cambios: [], bloqueos: [expect.stringMatching(/tu líder.*Puedo crear HU/)] });
    const on = (await ana.browser.req("POST", "/api/azure/hu-permission", {})).body as HuPermissionChange;
    expect(on).toMatchObject({ estado: "activo", comprobacion: { puede: true, motivo: "permitido", proyecto: DEMO }, mensaje: expect.stringMatching(/no se creó nada/) });
    expect((await view(ana.browser)).proyectos).toMatchObject([{ proyecto: DEMO, estado: "activo" }]);
    expect(JSON.parse(await accessEnv(a.store, ana.user.id))).toMatchObject({ role: "usuario", huProjects: [{ project: DEMO }] });
    const p = (await ana.browser.req("POST", "/api/azure/changes", { acciones: [huAction] })).body as AzureProposal;
    expect(p.bloqueos).toEqual([]);
    expect(p.cambios[0]).toMatch(/Crear HU «Tablero de solicitudes por canal»/);
    // Le quitaron el permiso en Azure: no se escribe, se dice y Linky lo quita.
    denegado.add(ana.user.id);
    const done = (await ana.browser.req("POST", "/api/azure/changes/apply", { snapshot: p.snapshot })).body as AzureApplied;
    expect(done).toMatchObject({ ok: false, permisoHuRetirado: { proyecto: DEMO }, mensaje: expect.stringMatching(/pedírsela a tu líder/) });
    expect((await view(ana.browser)).proyectos).toEqual([]);
    expect((await a.store.auditEntries(50)).some((e) => e.action === "azure.hu-permission.denied")).toBe(true);
  }, 120_000);

  it("si Azure no lo permite, no se activa y dice por qué; quitarlo lo desactiva", async () => {
    const { ana, luis } = await area();
    denegado.add(luis.user.id);
    const no = (await luis.browser.req("POST", "/api/azure/hu-permission", { proyecto: DEMO })).body as HuPermissionChange;
    expect(no).toMatchObject({ estado: "no", comprobacion: { puede: false, motivo: "sin_permiso" }, proyectos: [], mensaje: expect.stringMatching(/No se activó.*líder/) });
    await ana.browser.req("POST", "/api/azure/hu-permission", {});
    const off = (await ana.browser.req("POST", "/api/azure/hu-permission", { proyecto: DEMO, quitar: true })).body as HuPermissionChange;
    expect(off).toMatchObject({ estado: "no", proyectos: [], mensaje: expect.stringMatching(/Quitado/) });
  }, 120_000);

  it("el líder a su equipo y el admin a cualquiera; sin Azure queda pendiente y se comprueba al conectarlo", async () => {
    const { a, admin, lider, ana, luis } = await area();
    expect((await lider.browser.req("POST", `/api/team/hu-permission/${luis.user.id}`, { proyecto: DEMO })).status).toBe(404);
    expect((await ana.browser.req("POST", `/api/team/hu-permission/${lider.user.id}`, { proyecto: DEMO })).status).toBe(404);
    expect((await lider.browser.req("POST", `/api/team/hu-permission/${ana.user.id}`, { proyecto: DEMO })).body).toMatchObject({ estado: "activo" });
    expect((await view(lider.browser)).equipo).toMatchObject([{ nombre: "Ana Pérez", porRol: false, proyectos: [{ proyecto: DEMO, estado: "activo" }] }]);
    expect((await lider.browser.req("POST", `/api/team/hu-permission/${ana.user.id}`, { proyecto: DEMO, quitar: true })).body).toMatchObject({ proyectos: [] });
    // Luis aún no conecta Azure: el admin se lo deja pendiente, que no da permiso hasta comprobarlo.
    sinAzure.add(luis.user.id);
    expect((await admin.req("POST", `/api/team/hu-permission/${luis.user.id}`, { org: "https://dev.azure.com/EjemploOrg", proyecto: DEMO })).body).toMatchObject({ estado: "pendiente", mensaje: expect.stringMatching(/Pendiente de comprobar/) });
    expect(JSON.parse(await accessEnv(a.store, luis.user.id)).huProjects).toBeUndefined();
    expect(createsHu((await a.store.userById(luis.user.id))!)).toBe(false);
    sinAzure.delete(luis.user.id);
    const user = (await a.store.userById(luis.user.id))!;
    await checkPending(a.store, a.workspaces.forUser(user), user);
    expect((await view(luis.browser)).proyectos).toMatchObject([{ proyecto: DEMO, estado: "activo", org: "https://dev.azure.com/EjemploOrg" }]);
  }, 120_000);

  it("por chat: leerlo no cambia nada; activarlo o quitarlo lleva su tarjeta, también en Acceso total, y el asistente no lo enciende por su cuenta", async () => {
    const { a, ana } = await area();
    const ctx = async (): Promise<ToolContext> => {
      const user = (await a.store.userById(ana.user.id))!;
      return { user, store: a.store, conversationId: "c", ws: a.workspaces.forUser(user), files: {} as never, memory: {} as never, history: { messages: [], previews: {} } };
    };
    const set = buildToolSet(await ctx());
    expect(set.azure_hu_permission).toBeDefined();
    // Cambiarlo no tiene execute: corta el turno y espera la decisión de la persona.
    expect(set.hu_permiso_cambiar).toBeDefined();
    expect((set.hu_permiso_cambiar as { execute?: unknown }).execute).toBeUndefined();
    expect(pairsOf("azure_hu_permission")).toEqual(expect.arrayContaining(["hu_permiso_cambiar", "lider_pedir"]));
    // Lo que pide un bloqueo no se activa con la herramienta de leer: dice que lleva tarjeta y que se ofrecen las dos salidas.
    const refused = await runTool("azure_hu_permission", { action: "activar" }, await ctx());
    expect(refused).toMatchObject({ ok: false, text: expect.stringMatching(/tarjeta.*hu_permiso_cambiar.*pedírsela a su líder o activar/s) });
    expect((await a.store.userById(ana.user.id))!.huProjects ?? []).toEqual([]);
    // La tarjeta: se pregunta en cualquier modo, también en Acceso total.
    const card = await cardFor("hu_permiso_cambiar", await ctx(), { action: "activar", project: DEMO });
    expect(card).toMatchObject({ title: "Activar «Puedo crear HU»", summary: [expect.stringMatching(new RegExp(`«${DEMO}».*sin pasar por tu líder`)), expect.stringMatching(/sin crear nada/)] });
    expect(card.blocked).toBeUndefined();
    for (const mode of ["normal", "total"] as const) expect(await askReason(mode, "hu_permiso_cambiar", (await ctx()).history, card.backing)).toMatch(/Cambia lo que puedes hacer en Azure/);
    // Con su Permitir, se comprueba en Azure sin crear nada y queda activo; quitarlo lo desactiva.
    const on = JSON.parse((await runApproved("hu_permiso_cambiar", { action: "activar" }, await ctx())).text) as { estado: string; mensaje: string };
    expect(on).toMatchObject({ estado: "activo", mensaje: expect.stringMatching(/Activo/) });
    expect(JSON.parse((await runTool("azure_hu_permission", {}, await ctx())).text)).toMatchObject({ porRol: false, proyectos: [{ proyecto: DEMO, estado: "activo" }] });
    expect(JSON.parse((await runApproved("hu_permiso_cambiar", { action: "quitar", project: DEMO }, await ctx())).text)).toMatchObject({ estado: "no", proyectos: [] });
  }, 120_000);
});
