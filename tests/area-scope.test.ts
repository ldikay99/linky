/**
 * Alcance del rol en Azure (LINKY_ACCESS, ver agent/lib/azure/scope.ts): usuario escribe solo en lo asignado
 * a su usuario; un líder, también en lo que lleva su etiqueta o está asignado a su equipo, y cierra y crea HU; admin y
 * owner, lo mismo con lo de todas las personas.
 * Todo contra el doble HTTP de Azure: ninguna prueba llama a Azure.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHttpAzureClient } from "../agent/lib/azure/client.js";
import { createFakeAzure, DEMO_ORG, DEMO_PROJECT } from "../agent/lib/azure/fakeHttp.js";
import { previewRecycle } from "../agent/lib/azure/recycle.js";
import { outOfScope, parseScope, setWriteScope, type WriteScope } from "../agent/lib/azure/scope.js";
import { rejectCloseIntents } from "../agent/lib/azure/states.js";
import { previewTaskCreate, previewTaskUpdate, resolveTaskState, type TaskContext } from "../agent/lib/azure/tasks.js";
import { tagsToRead, whoTags } from "../agent/lib/azure/team.js";
import { enforcePoliciesOnChange } from "../agent/lib/apply/policy.js";
import { createEmptyProfile, defaultEvidence } from "../agent/lib/profile/store.js";

afterEach(() => setWriteScope(undefined));

const ME = { uniqueName: "persona.demo@ejemplo.com", displayName: "Persona Demo" };
const OTHER = { displayName: "Otra Persona", uniqueName: "otra@ejemplo.com", id: "x-1" };
const USUARIO: WriteScope = { role: "usuario", team: [] };
const ADMIN: WriteScope = { role: "admin", team: ["ana@ejemplo.com"], tags: ["Davis Díaz"] };
const OWNER: WriteScope = { role: "owner", team: [] };
const LIDER: WriteScope = { role: "lider", teamTag: "Davis Díaz", team: ["ana@ejemplo.com"] };

function setup() {
  const az = createFakeAzure();
  const ctx: TaskContext = {
    organizationUrl: DEMO_ORG,
    auth: { pat: "doble" },
    fetchImpl: az.fetch,
    style: { title: "<Verbo> <objeto>", description: "Qué se hizo.", approvedAt: "x" },
    profile: null,
    evidencePolicy: defaultEvidence(),
    dateYmd: "2026-11-24",
    todayYmd: "2026-11-24",
  };
  const client = () => createHttpAzureClient({ organizationUrl: DEMO_ORG, project: DEMO_PROJECT, pat: "doble" }, az.fetch);
  const assign = (id: number, who: unknown, tags = "Equipo Datos") => Object.assign(az.items.get(id)!.fields, { "System.AssignedTo": who, "System.Tags": tags });
  return { az, ctx, client, assign };
}

describe("alcance: quién cuenta como suyo o de su equipo", () => {
  it("lee LINKY_ACCESS; ilegible o con rol desconocido queda como usuario sin equipo (falla cerrado)", () => {
    expect(parseScope(undefined)).toBeNull();
    expect(parseScope("")).toBeNull();
    expect(parseScope('{"role":"lider","teamTag":" DAVIS DIAZ ","team":["ana@e.co","no-es-correo"]}')).toEqual({ role: "lider", teamTag: "DAVIS DIAZ", team: ["ana@e.co"] });
    expect(parseScope('{"role":"usuario","teamTag":"X","team":["ana@e.co"]}')).toEqual({ role: "usuario", teamTag: undefined, team: [] });
    expect(parseScope('{"role":"jefe"}')).toEqual({ role: "usuario", teamTag: undefined, team: [] });
    expect(parseScope('{"role":"scrum","team":["ana@e.co"]}')).toEqual({ role: "usuario", teamTag: undefined, team: [] }); // ya no existe
    expect(parseScope('{"role":"admin","team":["ana@e.co"],"tags":["DAVIS DIAZ"," "]}')).toEqual({ role: "admin", teamTag: undefined, team: ["ana@e.co"], tags: ["DAVIS DIAZ"] });
    expect(parseScope('{"role":"lider","team":[],"tags":["OTRA"]}')).toEqual({ role: "lider", teamTag: undefined, team: [] });
    expect(parseScope("{roto")).toEqual({ role: "usuario", team: [] });
  });

  it("usuario: solo lo asignado a él; líder, admin y owner: lo que su token puede cambiar (Linky no los recorta)", () => {
    const mine = { "System.AssignedTo": { ...ME, id: "me" } };
    const tagged = { "System.AssignedTo": OTHER, "System.Tags": "Equipo Datos; DAVIS DIAZ" };
    const teamMate = { "System.AssignedTo": "Ana Pérez <ANA@ejemplo.com>" };
    const unassigned = { "System.Tags": "Equipo Datos" };
    expect(outOfScope(USUARIO, ME, 1, mine)).toBeNull();
    for (const f of [tagged, teamMate, unassigned]) expect(outOfScope(USUARIO, ME, 1, f)).toMatch(/solo cambias lo que está asignado a ti/);
    for (const f of [mine, tagged, teamMate, unassigned, { "System.AssignedTo": OTHER, "System.Tags": "OTRO LIDER" }]) expect(outOfScope(LIDER, ME, 1, f)).toBeNull();
    expect(outOfScope({ role: "lider", team: [] }, ME, 1, { "System.AssignedTo": OTHER })).toBeNull();
    for (const s of [ADMIN, OWNER]) for (const f of [mine, tagged, teamMate, unassigned]) expect(outOfScope(s, ME, 1, f)).toBeNull();
  });
});

describe("alcance al escribir en Azure", () => {
  it("usuario: actualiza lo suyo; lo de otra persona se bloquea en el preview y al escribir, sin tocar Azure", async () => {
    setWriteScope(USUARIO);
    const { az, ctx, client, assign } = setup();
    expect((await previewTaskUpdate({ id: 4102, addHours: 1 }, ctx)).blockers).toEqual([]);
    assign(4102, OTHER);
    expect((await previewTaskUpdate({ id: 4102, addHours: 1 }, ctx)).blockers.join()).toMatch(/Fuera de tu alcance: #4102 está asignado a Otra Persona/);
    // Aunque alguien salte el preview, el cliente de Azure lo vuelve a revisar antes del PATCH.
    await expect(client().updateWorkItem(4102, [{ op: "add", path: "/fields/System.Title", value: "x" }])).rejects.toThrow(/Fuera de tu alcance/);
    await expect(previewRecycle({ organizationUrl: DEMO_ORG, auth: { pat: "doble" }, fetchImpl: az.fetch }, 4102)).rejects.toThrow(/Fuera de tu alcance/);
    expect(az.writes()).toEqual([]);
    // Lo suyo sí se escribe.
    await client().updateWorkItem(4103, [{ op: "add", path: "/fields/Microsoft.VSTS.Scheduling.CompletedWork", value: 1 }]);
    expect(az.writes().map((w) => `${w.method} ${w.path.split("/").pop()}`)).toEqual(["PATCH 4103"]);
  });

  it("usuario: no crea HU, no cierra y sus Tasks van asignadas a su usuario de Azure", async () => {
    setWriteScope(USUARIO);
    const { az, ctx, client } = setup();
    await expect(client().createWorkItem("User Story", [{ op: "add", path: "/fields/System.Title", value: "HU nueva" }])).rejects.toThrow(/las HU de este proyecto las crea tu líder/);
    await expect(client().updateWorkItem(4103, [{ op: "add", path: "/fields/System.State", value: "Cerrado" }])).rejects.toThrow(/cerrar \(Cerrado\) lo hace el líder/);
    await expect(client().createWorkItem("Task", [{ op: "add", path: "/fields/System.AssignedTo", value: "otra@ejemplo.com" }])).rejects.toThrow(/asignada a ti/);
    expect(az.writes()).toEqual([]);
    const other = await previewTaskCreate({ parentId: 4100, title: "Consulta - Datos", description: "Qué se hizo.", assignedTo: "otra@ejemplo.com" }, ctx);
    expect(other.blockers.join()).toMatch(/una Task tuya va asignada a ti/);
    const own = await previewTaskCreate({ parentId: 4100, title: "Consulta - Datos", description: "Qué se hizo." }, ctx);
    expect(own.campos.find((c) => c.referencia === "System.AssignedTo")).toMatchObject({ valor: expect.stringContaining("persona.demo@ejemplo.com"), origen: "tu usuario en Azure" });
    expect(() => rejectCloseIntents({ a1: "cerrado" }, false)).toThrow(/no cierra/);
    expect(resolveTaskState({ workItemType: "Task", fields: [], states: [{ name: "Cerrado", category: "Completed" }], transitions: [] }, "Cerrado").error).toMatch(/no cierra/);
  });

  it("usuario con «Puedo crear HU» en el proyecto: el cliente le deja crear la HU ahí y en otro proyecto no", async () => {
    setWriteScope({ ...USUARIO, huProjects: [{ organizationUrl: DEMO_ORG, project: DEMO_PROJECT }] });
    const { az } = setup();
    const created = await createHttpAzureClient({ organizationUrl: DEMO_ORG, project: DEMO_PROJECT, pat: "doble" }, az.fetch).createWorkItem("User Story", [{ op: "add", path: "/fields/System.Title", value: "HU propia" }]);
    expect(az.items.get(created.id)?.fields["System.Title"]).toBe("HU propia");
    await expect(createHttpAzureClient({ organizationUrl: DEMO_ORG, project: "Proyecto Anexo", pat: "doble" }, az.fetch).createWorkItem("User Story", [{ op: "add", path: "/fields/System.Title", value: "HU ajena" }])).rejects.toThrow(/crea tu líder/);
  });

  it("líder: escribe y cierra lo de su equipo y lo de otros (Azure decide), cierra HU y crea HU", async () => {
    setWriteScope(LIDER);
    const { az, ctx, client, assign } = setup();
    assign(4102, OTHER, "Equipo Datos; DAVIS DIAZ");
    const close = await previewTaskUpdate({ id: 4102, state: "cerrado" }, ctx);
    expect(close.blockers).toEqual([]);
    expect(close.campos.find((c) => c.referencia === "System.State")?.valor).toBe("En Curso → Cerrado");
    await client().updateWorkItem(4102, [{ op: "add", path: "/fields/System.State", value: "Cerrado" }]);
    expect(az.items.get(4102)?.fields["System.State"]).toBe("Cerrado");
    // La HU de su equipo también se cierra por aquí; Removido nunca (eso es la papelera).
    assign(4100, OTHER, "DAVIS DIAZ");
    expect((await previewTaskUpdate({ id: 4100, state: "Cerrado" }, ctx)).blockers).toEqual([]);
    expect(resolveTaskState({ workItemType: "Task", fields: [], states: [{ name: "Removido", category: "Removed" }], transitions: [] }, "Removido", true).error).toMatch(/no cierra/);
    await client().createWorkItem("User Story", [{ op: "add", path: "/fields/System.Title", value: "HU_050_CO_242_TABLERO" }]);
    // Lo de otra persona sin su etiqueta y sin estar a su cargo: también (solo con su token).
    assign(4103, OTHER, "OTRO EQUIPO");
    expect((await previewTaskUpdate({ id: 4103, state: "cerrado" }, ctx)).blockers).toEqual([]);
    await client().updateWorkItem(4103, [{ op: "add", path: "/fields/System.State", value: "Cerrado" }]);
    expect(az.items.get(4103)?.fields["System.State"]).toBe("Cerrado");
    expect(() => rejectCloseIntents({ a1: "cerrado" }, true)).not.toThrow();
  });

  it("líder y admin: crean HU para cualquiera", async () => {
    const { client } = setup();
    const hu = (who: string, tags = "") => client().createWorkItem("User Story", [
      { op: "add", path: "/fields/System.Title", value: "HU_051_CO_242_PRUEBA" },
      { op: "add", path: "/fields/System.AssignedTo", value: who },
      ...(tags ? [{ op: "add" as const, path: "/fields/System.Tags", value: tags }] : []),
    ]);
    setWriteScope(LIDER);
    await hu("ana@ejemplo.com");
    await hu("nueva@ejemplo.com", "Equipo Datos; DAVIS DIAZ");
    await hu("otra@ejemplo.com");
    setWriteScope(ADMIN);
    await hu("otra@ejemplo.com");
  });

  it("admin: cierra lo de cualquiera sin que lleve etiqueta", async () => {
    setWriteScope(ADMIN);
    const { az, ctx, client, assign } = setup();
    assign(4102, OTHER, "OTRO EQUIPO");
    expect((await previewTaskUpdate({ id: 4102, state: "cerrado" }, ctx)).blockers).toEqual([]);
    await client().updateWorkItem(4102, [{ op: "add", path: "/fields/System.State", value: "Cerrado" }]);
    expect(az.items.get(4102)?.fields["System.State"]).toBe("Cerrado");
  });

  it("quién etiqueta: sin pedir una, un líder ve su etiqueta y admin las de todos; pedida, cualquiera (es una lectura)", async () => {
    expect(() => tagsToRead(USUARIO)).toThrow(/líder y admin/);
    expect(tagsToRead(LIDER)).toEqual(["Davis Díaz"]);
    expect(tagsToRead(LIDER, "OTRO LIDER")).toEqual(["OTRO LIDER"]);
    // Sin etiqueta puesta: la que forma su nombre; sin nombre, se pide.
    expect(tagsToRead({ role: "lider", team: [] }, undefined, { displayName: "Davis Diaz Mestra" })).toEqual(["DAVIS DIAZ", "DAVIS MESTRA"]);
    expect(() => tagsToRead({ role: "lider", team: [] })).toThrow(/indica la etiqueta/);
    expect(tagsToRead({ ...ADMIN, teamTag: "JEFA" })).toEqual(["JEFA", "Davis Díaz"]);
    expect(tagsToRead(ADMIN, "OTRO LIDER")).toEqual(["OTRO LIDER"]);
    expect(() => tagsToRead(null)).toThrow(/--tag/);

    const item = (id: number, type: string, state: string, who: unknown, tags: string) => ({ id, fields: { "System.Title": `Item ${id}`, "System.State": state, "System.WorkItemType": type, "System.IterationPath": "Datos\\Sprint 21", "System.TeamProject": "Datos", "System.AssignedTo": who, "System.Tags": tags } });
    const ana = { displayName: "Ana Pérez", uniqueName: "Ana@ejemplo.com" };
    const rows = [
      item(1, "User Story", "Active", ana, "Equipo; DAVIS DIAZ"),
      item(2, "Task", "Active", ana, "davis diaz"),
      item(3, "Task", "Closed", ana, "DAVIS DIAZ"),
      item(4, "Task", "Active", OTHER, "DAVIS DIAZ"),
      item(5, "Task", "Active", OTHER, "DAVIS DIAZ JUNIOR"), // contiene el texto, pero es otra etiqueta
    ];
    const queries: string[] = [];
    const fetchImpl = (async (url: string, init?: { body?: string }) => {
      const body = init?.body ? (JSON.parse(init.body) as { query?: string }) : {};
      if (body.query) queries.push(body.query);
      const json = url.includes("/wiql") ? { workItems: rows.map((r) => ({ id: r.id })) } : url.includes("workitemsbatch") ? { value: rows } : { value: [{ name: "Active", category: "InProgress" }, { name: "Closed", category: "Completed" }] };
      return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const read = (all = false) => whoTags({ organizationUrl: DEMO_ORG, auth: { pat: "doble" }, tags: ["DAVIS DIAZ"], team: ["ana@ejemplo.com", "luis@ejemplo.com"], all, fetchImpl });
    const [t] = await read();
    expect(queries[0]).toContain("[System.Tags] CONTAINS 'DAVIS DIAZ'");
    expect(t.personas.map((p) => [p.nombre, p.hu, p.tasks])).toEqual([["Ana Pérez", 1, 1], ["Otra Persona", 0, 1]]);
    expect(t.sinEtiquetar).toEqual(["luis@ejemplo.com"]);
    expect((await read(true))[0].personas[0].tasks).toBe(2);
  });

  it("apply del día: con rol decide el rol (no el perfil); sin rol, como siempre", () => {
    const profile = createEmptyProfile({ azure: { organizationUrl: DEMO_ORG, project: DEMO_PROJECT, defaultTags: [] }, workContext: { occupation: "Datos", projectContext: "Tableros" }, responsibility: {} });
    profile.huCreation = "user_or_ai_with_approval";
    const hu = { op: "create", clientKey: "k", workItemType: "User Story", fields: {} } as never;
    const close = { op: "transition", clientKey: "k", workItemId: 7, toState: "Closed", intent: "cerrado" } as never;
    expect(enforcePoliciesOnChange(profile, hu)).toEqual({ ok: true });
    expect(enforcePoliciesOnChange(profile, hu, USUARIO).ok).toBe(false);
    expect(enforcePoliciesOnChange(profile, close).ok).toBe(false);
    expect(enforcePoliciesOnChange(profile, close, USUARIO).ok).toBe(false);
    for (const s of [LIDER, ADMIN, OWNER]) expect(enforcePoliciesOnChange(profile, close, s)).toEqual({ ok: true });
    // Owner decide en su perfil si crea las HU; a líder y admin se lo da el rol.
    profile.huCreation = "leader_or_third_party_only";
    expect([LIDER, ADMIN, OWNER].map((s) => enforcePoliciesOnChange(profile, hu, s).ok)).toEqual([true, true, false]);
  });
});
