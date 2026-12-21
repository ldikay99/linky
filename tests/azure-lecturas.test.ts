/**
 * Lecturas de Azure con solo el token (azure/explore.ts): sin perfil ni etiqueta se lee todo lo que el token puede leer,
 * el proyecto sale de los items de la persona y nada vuelve vacío sin decir por qué. La etiqueta de un líder que no la tiene
 * puesta sale de las etiquetas de líder del área (scope.ts): con ella filtra «su equipo» y escribe en lo de su equipo.
 * Todo contra el doble HTTP: ninguna prueba llama a Azure.
 */
import { afterEach, describe, expect, it } from "vitest";
import { defaultProject, findItems, sprintBoard } from "../agent/lib/azure/explore.js";
import { createFakeAzure, DEMO_ORG, DEMO_OTHER, DEMO_PROJECT } from "../agent/lib/azure/fakeHttp.js";
import { createAzureReader } from "../agent/lib/azure/http.js";
import { previewManage } from "../agent/lib/azure/manage.js";
import { outOfScope, setWriteScope, tagForNames, teamTagOf, type WriteScope } from "../agent/lib/azure/scope.js";

const TODAY = "2026-11-24";
const auth = { pat: "doble" };
const YO = { displayName: "Persona Demo", uniqueName: "persona.demo@ejemplo.com" };
const AJENA = { displayName: "Persona Ajena", uniqueName: "ajena@ejemplo.com" };
/** Un líder al que el admin no le puso etiqueta: las del área incluyen la que lo nombra. */
const SIN_ETIQUETA: WriteScope = { role: "lider", team: [], leaderTags: ["OTRO LIDER", "PERSONA DEMO"] };

afterEach(() => setWriteScope(undefined));

function setup(scope: WriteScope | null) {
  setWriteScope(scope);
  const az = createFakeAzure({ iterations: [{ name: "Sprint 12", start: "2026-11-16", finish: "2026-12-04" }] });
  // Lo que su equipo entregó: asignado a otra persona, con la etiqueta del líder.
  for (const id of [4102, 4103]) Object.assign(az.items.get(id)!.fields, { "System.AssignedTo": AJENA, "System.Tags": "Datos; PERSONA DEMO", "System.State": "Entregado" });
  const base = { organizationUrl: DEMO_ORG, auth, fetchImpl: az.fetch, scope, todayYmd: TODAY };
  return { az, base };
}

describe("etiqueta de equipo de un líder sin etiqueta puesta", () => {
  it("es la única etiqueta de líder del área que lo nombra (sin tildes ni mayúsculas, al menos dos palabras)", () => {
    expect(tagForNames(["DAVIS DIAZ", "JULIAN GARCIA"], ["Davis Díaz Mestra"])).toBe("DAVIS DIAZ");
    expect(tagForNames(["DAVIS DIAZ", "JULIAN GARCIA"], [undefined, "davis.diaz@ejemplo.com"])).toBe("DAVIS DIAZ");
    expect(tagForNames(["DAVIS"], ["Davis Díaz"])).toBeUndefined(); // una sola palabra no basta
    expect(tagForNames(["ANA RUIZ", "ANA RUIZ PEREZ"], ["Ana Ruiz Pérez"])).toBeUndefined(); // dos la nombran: no se adivina
    expect(tagForNames(["JULIAN GARCIA"], ["Davis Díaz"])).toBeUndefined();
    expect(teamTagOf(SIN_ETIQUETA, YO)).toBe("PERSONA DEMO");
    expect(teamTagOf({ ...SIN_ETIQUETA, teamTag: "PUESTA" }, YO)).toBe("PUESTA");
    expect(teamTagOf({ role: "usuario", team: [], leaderTags: ["PERSONA DEMO"] }, YO)).toBeUndefined();
  });

  it("un líder escribe con o sin etiqueta; un usuario, solo en lo suyo", () => {
    const item = { "System.AssignedTo": AJENA, "System.Tags": "PERSONA DEMO" };
    expect(outOfScope(SIN_ETIQUETA, YO, 1, item)).toBeNull();
    // Solo con su token: nada lo bloquea por etiqueta ni equipo (Azure decide).
    expect(outOfScope({ role: "lider", team: [] }, YO, 1, item)).toBeNull();
    expect(outOfScope({ role: "lider", team: [] }, YO, 1, { ...item, "System.Tags": "OTRO LIDER" })).toBeNull();
    expect(outOfScope({ role: "usuario", team: [] }, YO, 1, item)).toMatch(/solo cambias lo que está asignado a ti/);
  });

  it("solo con su token: «por cerrar» sale con la etiqueta de su nombre y el cierre no se bloquea", async () => {
    const { base } = setup({ role: "lider", team: [] });
    const r = await findItems({ ...base, equipo: true, estado: "entregado" });
    expect(r.items.map((i) => i.id).sort()).toEqual([4101, 4102, 4103]);
    expect(r.avisos?.join()).toMatch(/etiqueta con tu nombre \(PERSONA DEMO\)/);
    const p = await previewManage([{ accion: "cambiar", ids: [4102, 4103], estado: "cerrado" }], { ...base, project: DEMO_PROJECT });
    expect(p.blockers).toEqual([]);
  });

  it("«por cerrar» de un líder: lo entregado de su equipo sale y se puede cerrar", async () => {
    const { base } = setup(SIN_ETIQUETA);
    const r = await findItems({ ...base, equipo: true, estado: "entregado" });
    expect(r.items.map((i) => i.id).sort()).toEqual([4101, 4102, 4103]);
    expect(r.equipo).toEqual({ etiqueta: "PERSONA DEMO" });
    expect(r.avisos ?? []).toEqual([]);
    const p = await previewManage([{ accion: "cambiar", ids: [4102, 4103], estado: "cerrado" }], { ...base, project: DEMO_PROJECT });
    expect(p.blockers).toEqual([]);
  });

  it("sin etiqueta que lo nombre: igual lee todo, y el filtro de equipo dice qué le falta", async () => {
    const { az, base } = setup({ role: "lider", team: [] });
    for (const id of [4102, 4103]) az.items.get(id)!.fields["System.Tags"] = "Datos; OTRO LIDER";
    expect((await findItems({ ...base, etiqueta: "OTRO LIDER" })).items.map((i) => i.id).sort()).toEqual([4102, 4103]);
    const r = await findItems({ ...base, equipo: true, estado: "entregado" });
    expect(r.items.map((i) => i.id)).toEqual([4101]);
    expect(r.avisos?.join()).toMatch(/Es lo tuyo y lo que lleva una etiqueta con tu nombre \(PERSONA DEMO\)\. Si tu etiqueta es otra, filtra por ella/);
    expect(r.avisos?.join()).not.toMatch(/a cargo|admin/);
  });
});

describe("búsquedas que nunca vuelven vacías sin decir por qué", () => {
  it("ids: los que existen pero no cumplen los filtros y los que el token no puede leer", async () => {
    const { base } = setup({ role: "lider", team: [] });
    const r = await findItems({ ...base, ids: [4102, 4103, 999999], project: DEMO_PROJECT });
    expect(r.items.map((i) => i.id).sort()).toEqual([4102, 4103]);
    expect(r.faltan).toEqual({ noVisibles: [999999] });
    expect(r.avisos?.join()).toMatch(/#999999 no aparece en .*tu token no lo puede leer/);
    const f = await findItems({ ...base, ids: [4102], estado: "en_curso" });
    expect(f).toMatchObject({ total: 0, faltan: { otrosFiltros: [4102] } });
    expect(f.avisos?.join()).toMatch(/#4102 existe pero no cumple los filtros pedidos \(estado en_curso\)/);
    expect(f.nota).toMatch(/Nada coincide.*estado en_curso/);
  });

  it("un tablero vacío dice qué se pidió", async () => {
    const { base } = setup(null);
    const b = await sprintBoard({ ...base, project: DEMO_PROJECT, etiqueta: "NADIE" });
    expect(b.hus).toEqual([]);
    expect(b.avisos?.join()).toMatch(/Nada en Sprint 12 de .* \(etiqueta NADIE\)/);
    const team = await sprintBoard({ ...base, scope: SIN_ETIQUETA, project: DEMO_PROJECT, equipo: true });
    expect(team.equipo).toEqual({ etiqueta: "PERSONA DEMO" });
    expect(team.hus[0].tasks.map((t) => t.id)).toEqual([4101, 4102, 4103]);
  });
});

describe("buscar por persona", () => {
  it("cada palabra del nombre, en cualquier orden y con otros nombres en medio", async () => {
    const { az, base } = setup({ role: "lider", team: [] });
    az.items.get(4102)!.fields["System.AssignedTo"] = { displayName: "Julian David Gonzalez Garcia", uniqueName: "julian.gonzalez@ejemplo.com" };
    expect((await findItems({ ...base, persona: "julian garcia", estado: "todos" })).items.map((i) => i.id)).toEqual([4102]);
    expect((await findItems({ ...base, persona: "Garcia Julian", estado: "todos" })).items.map((i) => i.id)).toEqual([4102]);
    expect((await findItems({ ...base, persona: "julian perez", estado: "todos" })).items).toEqual([]);
  });
});

describe("sin perfil: el proyecto sale del token", () => {
  it("un sprint sin proyecto se busca en el de sus items más recientes, y lo dice", async () => {
    const { base } = setup({ role: "lider", team: [] });
    const r = await findItems({ ...base, sprint: "Sprint 12", estado: "entregado" });
    expect(r.proyecto).toBe(DEMO_PROJECT);
    expect(r.items.map((i) => i.id).sort()).toEqual([4101, 4102, 4103]);
    expect(r.avisos?.join()).toMatch(/se buscó en .*el proyecto de tus items más recientes/);
  });

  it("el más frecuente entre lo suyo; sin nada suyo, el único de la organización o la lista para elegir", async () => {
    const { az } = setup(null);
    const reader = () => createAzureReader({ organizationUrl: DEMO_ORG, auth, fetchImpl: az.fetch });
    az.items.set(4500, { id: 4500, rev: 1, relations: [], fields: { "System.WorkItemType": "Task", "System.TeamProject": DEMO_OTHER, "System.AssignedTo": YO, "System.State": "En Curso" } });
    expect(await defaultProject(reader())).toBe(DEMO_PROJECT);
    for (const i of az.items.values()) i.fields["System.AssignedTo"] = AJENA;
    await expect(defaultProject(reader())).rejects.toThrow(/No sé en qué proyecto buscar.*Proyecto Anexo/);
  });
});
