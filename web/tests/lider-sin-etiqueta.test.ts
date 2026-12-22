/**
 * Un líder sin etiqueta de equipo no queda a ciegas: Linky usa la etiqueta de líder del área que lo nombra (linky/access.ts),
 * nadie la configura, y el asistente sabe su rol: trabaja con lo que su token puede y cerrar lo entregado le toca a él
 * (ai/system.ts). Además, el conector de Azure llega con la organización del
 * área ya puesta. Nombres ficticios; nada llama a Azure ni a un modelo.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { registerAzureOrg } from "../../agent/lib/azure/orgs.js";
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
    const otro = await addMember(a, admin, "julia.gil@empresa.co", "Julia Gil", "203.0.113.42", { role: "lider" });
    const ana = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.43", { leaderId: lider.user.id });
    await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["DARIO RIOS", "JULIA GIL"], excluir: [], proyecto: "Proyecto Demo" });
    return { a, admin, lider, otro, ana };
  }

  it("el CLI recibe la etiqueta que lo nombra, sin que nadie se la ponga", async () => {
    const { a, lider } = await area();
    expect(JSON.parse(await accessEnv(a.store, lider.user.id))).toMatchObject({ role: "lider", teamTag: "DARIO RIOS", team: ["ana@empresa.co"] });
  });

  it("el asistente sabe su rol: trabaja con su token, su etiqueta solo filtra y cerrar lo entregado le toca a él; un usuario, que es de un líder", async () => {
    const { a, lider, ana } = await area();
    const info = await roleInfo(a.store, (await a.store.userById(lider.user.id))!);
    expect(info).toEqual({ role: "lider", etiqueta: "DARIO RIOS" });
    const text = roleText(info);
    expect(text).toMatch(/Rol en Linky: líder/);
    expect(text).toMatch(/Con su token basta.*de cualquier persona/);
    expect(text).not.toMatch(/a cargo|Ana Pérez/);
    expect(text).toMatch(/cierra las HU y Tasks \(las que están en Entregado esperan su cierre\).*no necesita pedírselo a nadie/);
    expect(text).not.toMatch(/el admin|Su líder/);
    const usuario = roleText(await roleInfo(a.store, (await a.store.userById(ana.user.id))!));
    expect(usuario).toMatch(/Rol en Linky: usuario.*le tocan a un líder \(el suyo es Darío Ríos Mena\)/);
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
