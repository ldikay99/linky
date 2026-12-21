/**
 * Un líder sin etiqueta de equipo no queda a ciegas: Linky usa la etiqueta de líder del área que lo nombra (linky/access.ts),
 * el admin la ve como deducida (o «Líder sin etiqueta de equipo») en Personas, y el asistente sabe su rol: qué es su
 * equipo y que cerrar lo entregado le toca a él (ai/system.ts). Además, el conector de Azure llega con la organización del
 * área ya puesta. Nombres ficticios; nada llama a Azure ni a un modelo.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { registerAzureOrg } from "../../agent/lib/azure/orgs.js";
import type { AdminUser } from "../shared/protocol.js";
import { accessEnv, roleInfo } from "../server/linky/access.js";
import { roleText, systemParts } from "../server/ai/system.js";
import { FAST, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

describe.each(BACKENDS)("líder sin etiqueta en %s", (backend) => {
  async function area(overrides = {}) {
    const a = await makeApp(backend, "multi", overrides, FAST, false);
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "dario.rios@empresa.co", "Darío Ríos Mena", "203.0.113.41", { role: "lider" });
    const otro = await addMember(a, admin, "julia.gil@empresa.co", "Julia Gil", "203.0.113.42", { role: "lider", teamTag: "JULIA GIL" });
    const ana = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.43", { leaderId: lider.user.id });
    await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["DARIO RIOS", "JULIA GIL"], excluir: [], proyecto: "Proyecto Demo" });
    return { a, admin, lider, otro, ana };
  }

  it("el CLI recibe la etiqueta que lo nombra; si otro líder ya la tiene, o ninguna lo nombra, ninguna", async () => {
    const { a, admin, lider } = await area();
    expect(JSON.parse(await accessEnv(a.store, lider.user.id))).toMatchObject({ role: "lider", teamTag: "DARIO RIOS", team: ["ana@empresa.co"] });
    const people = (await admin.req("GET", "/api/admin/users")).body as unknown as AdminUser[];
    expect(people.find((p) => p.id === lider.user.id)).toMatchObject({ teamTag: null, teamTagDeducida: "DARIO RIOS" });
    // Otro líder ya la tiene puesta: no se le atribuye a este.
    const julia = people.find((p) => p.name === "Julia Gil")!;
    await admin.req("PATCH", `/api/admin/users/${julia.id}`, { teamTag: "DARIO RIOS" });
    expect(JSON.parse(await accessEnv(a.store, lider.user.id)).teamTag).toBeUndefined();
    const after = (await admin.req("GET", "/api/admin/users")).body as unknown as AdminUser[];
    expect(after.find((p) => p.id === lider.user.id)).toMatchObject({ teamTag: null, teamTagDeducida: null });
  });

  it("el asistente sabe su rol: su equipo, su etiqueta y que cerrar lo entregado le toca a él; un usuario, que es de su líder", async () => {
    const { a, lider, ana } = await area();
    const info = await roleInfo(a.store, (await a.store.userById(lider.user.id))!);
    expect(info).toMatchObject({ role: "lider", etiqueta: "DARIO RIOS", etiquetaDeducida: true, aCargo: ["Ana Pérez"] });
    const text = roleText(info);
    expect(text).toMatch(/Rol en Linky: líder/);
    expect(text).toMatch(/Su equipo: lo que lleva su etiqueta «DARIO RIOS» en Azure y lo de Ana Pérez/);
    expect(text).toMatch(/Con su token basta.*de cualquier persona\. No le hables de personas a cargo/);
    expect(text).toMatch(/cierra las HU y Tasks \(las que están en Entregado esperan su cierre\).*no necesita pedírselo a nadie/);
    expect(text).not.toMatch(/el admin|Su líder/);
    const usuario = roleText(await roleInfo(a.store, (await a.store.userById(ana.user.id))!));
    expect(usuario).toMatch(/Rol en Linky: usuario.*le tocan a su líder \(Darío Ríos Mena\)/);
    // Va en lo de la persona (el mensaje de sistema que se añade), no en lo fijo.
    const { fijo, resto } = systemParts({ userName: "Darío", today: "2026-12-21", timeZone: "America/Bogota", role: info });
    expect(resto).toContain("Rol en Linky: líder");
    expect(fijo).not.toContain("Rol en Linky");
  });

  it("el conector de Azure trae la organización del área: la de la instalación o la principal del admin", async () => {
    const fixed = await area({ azureOrg: "https://dev.azure.com/AreaDemo" });
    expect((await fixed.ana.browser.req("GET", "/api/connectors/azure/org")).body).toEqual({ organizationUrl: "https://dev.azure.com/AreaDemo" });
    const { a, ana } = await area();
    expect((await ana.browser.req("GET", "/api/connectors/azure/org")).body).toEqual({ organizationUrl: null });
    const admin = (await a.store.userByEmail("admin@empresa.co"))!;
    await registerAzureOrg({ organizationUrl: "https://dev.azure.com/OrgDemo" }, { primary: true, dataDir: a.workspaces.forUser(admin).linkyDir });
    expect((await ana.browser.req("GET", "/api/connectors/azure/org")).body).toEqual({ organizationUrl: "https://dev.azure.com/OrgDemo" });
  });
});
