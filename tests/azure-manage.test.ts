/**
 * Mirar y gestionar Azure completo (azure/explore.ts, manage.ts y manageApply.ts): qué ve y qué puede cada rol, y que se
 * escriba exactamente lo aprobado. Todo contra el doble HTTP: ninguna prueba llama a Azure.
 */
import { afterEach, describe, expect, it } from "vitest";
import { findItems, itemDetail, orgProjects, sprintBoard } from "../agent/lib/azure/explore.js";
import { createFakeAzure, DEMO_ORG, DEMO_OTHER, DEMO_PROJECT } from "../agent/lib/azure/fakeHttp.js";
import { previewManage, sameDayIn, type Action, type ManagePreview } from "../agent/lib/azure/manage.js";
import { applyManage } from "../agent/lib/azure/manageApply.js";
import { setWriteScope, type WriteScope } from "../agent/lib/azure/scope.js";
import { tempDir } from "./support/tempDir.js";

const TODAY = "2026-11-24";
const auth = { pat: "doble" };
const USUARIO: WriteScope = { role: "usuario", team: [] };
const LIDER: WriteScope = { role: "lider", teamTag: "Equipo Ana", team: ["responsable.demo@ejemplo.com"] };
const ADMIN: WriteScope = { role: "admin", team: [] };
const RESPONSABLE = { displayName: "Responsable Demo", uniqueName: "responsable.demo@ejemplo.com" };
const AJENA = { displayName: "Persona Ajena", uniqueName: "ajena@ejemplo.com" };
const TARGET = "Microsoft.VSTS.Scheduling.TargetDate";

afterEach(() => setWriteScope(undefined));

async function setup(scope: WriteScope | null) {
  setWriteScope(scope);
  const az = createFakeAzure({
    iterations: [
      { name: "Sprint 12", start: "2026-11-16", finish: "2026-12-04" },
      { name: "Sprint 13", start: "2026-12-07", finish: "2026-12-18" },
    ],
  });
  Object.assign(az.items.get(4100)!.fields, { "System.AssignedTo": { displayName: "Persona Demo", uniqueName: "persona.demo@ejemplo.com" } });
  const dataDir = await tempDir("linky-manage-");
  const base = { organizationUrl: DEMO_ORG, auth, fetchImpl: az.fetch, scope, todayYmd: TODAY };
  const preview = (...actions: Action[]) => previewManage(actions, { ...base, project: DEMO_PROJECT });
  const apply = (p: ManagePreview, snapshot = p.snapshotHash) => applyManage(p, { approved: true, snapshot }, { auth, scope, fetchImpl: az.fetch, dataDir });
  const field = (id: number, ref: string) => az.items.get(id)!.fields[ref];
  return { az, base, preview, apply, field };
}

describe("lo que se lee: todo lo que el token puede leer, con filtros", () => {
  it("cualquier rol lee todo; «mi equipo» filtra: usuario, lo suyo; líder, también su etiqueta y su gente; admin, todo", async () => {
    const assignAll = (az: ReturnType<typeof createFakeAzure>) => {
      az.items.get(4102)!.fields["System.AssignedTo"] = RESPONSABLE;
      az.items.get(4103)!.fields["System.AssignedTo"] = AJENA;
    };
    const seen = async (scope: WriteScope, equipo?: boolean) => {
      const s = await setup(scope);
      assignAll(s.az);
      return (await findItems({ ...s.base, project: DEMO_PROJECT, equipo })).items.map((i) => i.id).sort();
    };
    for (const scope of [USUARIO, LIDER, ADMIN]) expect(await seen(scope)).toEqual([4100, 4101, 4102, 4103]);
    expect(await seen(USUARIO, true)).toEqual([4100, 4101]);
    expect(await seen(LIDER, true)).toEqual([4100, 4101, 4102]);
    expect(await seen(ADMIN, true)).toEqual([4100, 4101, 4102, 4103]);
  });

  it("un usuario consulta lo de otra persona y abre su Task; la HU trae todas sus Tasks", async () => {
    const { az, base } = await setup(USUARIO);
    az.items.get(4103)!.fields["System.AssignedTo"] = AJENA;
    az.items.get(4100)!.fields["System.AssignedTo"] = AJENA;
    expect((await findItems({ ...base, persona: "ajena@ejemplo.com" })).items.map((i) => i.id).sort()).toEqual([4100, 4103]);
    expect((await itemDetail({ ...base, id: 4103 })).persona).toBe("Persona Ajena");
    expect((await itemDetail({ ...base, id: 4100 })).tasks.map((t) => t.id)).toEqual([4101, 4102, 4103]);
  });

  it("filtra por estado, texto y HU; el tablero reparte las Tasks en su HU y suma la carga", async () => {
    const { base } = await setup(null);
    expect((await findItems({ ...base, estado: "en_curso", tipo: "task" })).items.map((i) => i.id)).toEqual([4102]);
    expect((await findItems({ ...base, texto: "tablero publicar" })).items.map((i) => i.id)).toEqual([4103]);
    const b = await sprintBoard({ ...base, project: DEMO_PROJECT });
    expect(b.sprint?.name).toBe("Sprint 12");
    expect(b.hus.map((h) => [h.id, h.tasks.length])).toEqual([[4100, 3]]);
    expect(b.personas[0]).toMatchObject({ tasks: 3, abiertas: 2, estimado: 13, hechas: 7 });
    expect(b.sprints.map((s) => s.nombre)).toEqual(["Sprint 12", "Sprint 13"]);
  });
});

describe("varios proyectos", () => {
  const YO = { displayName: "Persona Demo", uniqueName: "persona.demo@ejemplo.com" };
  const add = (az: ReturnType<typeof createFakeAzure>, id: number, fields: Record<string, unknown>) =>
    az.items.set(id, { id, rev: 1, relations: [], fields: { "System.TeamProject": DEMO_OTHER, "System.IterationPath": DEMO_OTHER, "System.AreaPath": DEMO_OTHER, "System.AssignedTo": YO, ...fields } });

  it("lista los proyectos con lo que la persona tiene en cada uno, y lo que le falta entregar por fecha", async () => {
    const { az, base } = await setup(USUARIO);
    add(az, 4500, { "System.WorkItemType": "Task", "System.Title": "Revisar el anexo", "System.State": "En Curso", [TARGET]: "2026-11-20T12:00:00Z" });
    add(az, 4501, { "System.WorkItemType": "Task", "System.Title": "De otra persona", "System.State": "En Curso", "System.AssignedTo": AJENA });
    add(az, 4502, { "System.WorkItemType": "Test Case", "System.Title": "Caso de prueba", "System.State": "En Curso" });
    const r = await orgProjects(base);
    expect(r.proyectos.find((p) => p.proyecto === DEMO_OTHER)).toEqual({ proyecto: DEMO_OTHER, abiertas: 1, atrasadas: 1, total: 1 });
    expect(r.proyectos.find((p) => p.proyecto === DEMO_PROJECT)).toMatchObject({ total: 4 });
    expect(r.pendientes[0].id).toBe(4500);
    expect(r.pendientes.map((x) => x.id)).not.toContain(4501);
  });

  it("un proyecto sin sprint en curso muestra todo lo que el token puede leer, y ahí también se crea", async () => {
    const { az, base } = await setup(LIDER);
    add(az, 4500, { "System.WorkItemType": "Task", "System.Title": "Revisar el anexo", "System.State": "Cerrado" });
    add(az, 4501, { "System.WorkItemType": "Task", "System.Title": "De otra persona", "System.State": "En Curso", "System.AssignedTo": AJENA });
    const b = await sprintBoard({ ...base, project: DEMO_OTHER });
    expect(b).toMatchObject({ completo: true, sprint: null, sprints: [], proyecto: DEMO_OTHER });
    expect(b.sueltas.map((t) => t.id).sort()).toEqual([4500, 4501]);
    const p = await previewManage([{ accion: "crear_hu", titulo: "Historia del anexo", descripcion: "Qué se necesita." }], { ...base, project: DEMO_OTHER });
    expect(p.blockers).toEqual([]);
    expect(p.steps[0]).toMatchObject({ kind: "create", project: DEMO_OTHER, fields: { "System.IterationPath": DEMO_OTHER } });
    // El mismo tablero, pedido completo en un proyecto que sí tiene sprint.
    expect(await sprintBoard({ ...base, project: DEMO_PROJECT, sprint: "todos" })).toMatchObject({ completo: true, sprint: null });
    expect((await sprintBoard({ ...base, project: DEMO_PROJECT })).completo).toBe(false);
  });
});

describe("gestionar: líder y admin", () => {
  it("crea una HU para alguien de su equipo con sus Tasks, en una sola aprobación", async () => {
    const { az, preview, apply, field } = await setup(LIDER);
    const p = await preview({
      accion: "crear_hu",
      titulo: "Tablero nuevo",
      descripcion: "Qué se necesita.",
      persona: "responsable.demo@ejemplo.com",
      tasks: [{ titulo: "Diseñar", descripcion: "Diseño.", dia: "2026-11-25", estimado: 3, campos: { Activity: "Design", SubActividad: "Análisis" } }],
    });
    expect(p.blockers).toEqual([]);
    expect(az.writes()).toEqual([]);
    const r = await apply(p);
    expect(r.ok).toBe(true);
    const [hu, task] = r.resultados.map((x) => x.id!);
    expect(field(hu, "System.Tags")).toBe("Equipo Ana"); // lo del equipo lleva su etiqueta
    expect(field(hu, "System.IterationPath")).toBe(`${DEMO_PROJECT}\\Sprint 12`);
    expect(field(task, "System.Parent")).toBe(hu);
    expect(String(field(task, TARGET))).toContain("2026-11-25");
  });

  it("para alguien de su equipo: prueba cada forma de encontrarlo en Azure y, si ninguna, crea sin asignar (o a su nombre) con un aviso", async () => {
    const { az, preview, apply, field } = await setup(LIDER);
    const base: Action = { accion: "crear_hu", titulo: "Tablero de canales", descripcion: "Qué se necesita.", si_no_esta: "nadie", tasks: [{ titulo: "Armar el tablero", dia: "2026-11-25", estimado: 2, campos: { Activity: "Design", SubActividad: "Análisis" } }] };
    // La cuenta de Linky no está en Azure; su nombre sí.
    const found = await preview({ ...base, persona: "ana@linky.local", persona_alternativas: ["Responsable Demo"] });
    expect(found.blockers).toEqual([]);
    expect(found.sinPersona).toBeUndefined();
    expect(found.mostrarAlUsuario[0]).toMatch(/asignada a Responsable Demo/);
    // Nadie aparece: la HU y su Task quedan sin asignar, con la etiqueta del líder, y se dice.
    const lost = await preview({ ...base, persona: "ana@linky.local", persona_alternativas: ["Ana Pérez"] });
    expect(lost.blockers).toEqual([]);
    expect(lost.sinPersona).toEqual(["ana@linky.local"]);
    expect(lost.avisos).toContain("No encontré a ana@linky.local en Azure: la HU queda sin asignar.");
    expect(lost.mostrarAlUsuario[0]).toMatch(/asignada a nadie/);
    const [hu, task] = (await apply(lost)).resultados.map((x) => x.id!);
    expect([field(hu, "System.AssignedTo"), field(task, "System.AssignedTo")]).toEqual([undefined, undefined]);
    expect(field(hu, "System.Tags")).toBe("Equipo Ana");
    // «yo»: a quien tiene la credencial. Sin `si_no_esta`, no encontrarla sigue bloqueando.
    expect((await preview({ ...base, persona: "ana@linky.local", si_no_esta: "yo" })).mostrarAlUsuario[0]).toMatch(/asignada a Persona Demo/);
    expect((await preview({ ...base, persona: "ana@linky.local", si_no_esta: undefined })).blockers[0]).toMatch(/No encontré a «ana@linky.local» en Azure/);
    // Está en Azure aunque no esté a su cargo ni lleve su etiqueta: un líder igual se la asigna (basta su token).
    const { preview: untagged } = await setup({ role: "lider", team: [] });
    const outside = await untagged({ ...base, persona: "Responsable Demo" });
    expect(outside.blockers).toEqual([]);
    expect(outside.mostrarAlUsuario[0]).toMatch(/asignada a Responsable Demo/);
    expect(az.items.size).toBeGreaterThan(0);
  });

  it("un líder cambia y asigna lo de cualquiera que su token pueda cambiar; un usuario, solo lo suyo", async () => {
    const { az, preview } = await setup(LIDER);
    az.items.get(4103)!.fields["System.AssignedTo"] = AJENA;
    expect((await preview({ accion: "cambiar", ids: [4103], estado: "en_curso" })).blockers).toEqual([]);
    const { preview: solo } = await setup({ ...LIDER, team: [] });
    expect((await solo({ accion: "cambiar", ids: [4102], persona: "responsable.demo@ejemplo.com" })).blockers).toEqual([]);
    const { az: az2, preview: usuario } = await setup({ role: "usuario", team: [] });
    az2.items.get(4103)!.fields["System.AssignedTo"] = AJENA;
    expect((await usuario({ accion: "cambiar", ids: [4103], estado: "en_curso" })).blockers[0]).toMatch(/Fuera de tu alcance/);
  });

  it("clona una HU con sus Tasks al sprint siguiente: sin avance, sin entrega real y cada una en su día hábil", async () => {
    const { az, preview, apply, field } = await setup(ADMIN);
    az.items.get(4100)!.fields["System.Title"] = "Tablero de seguimiento - S12";
    const p = await preview({ accion: "clonar", ids: [4100], sprint: "siguiente", con_tasks: true });
    expect(p.blockers).toEqual([]);
    const r = await apply(p);
    expect(r.resultados).toHaveLength(4);
    const [hu, first] = r.resultados.map((x) => x.id!);
    expect(field(hu, "System.Title")).toBe("Tablero de seguimiento - S13");
    expect(field(hu, "System.IterationPath")).toBe(`${DEMO_PROJECT}\\Sprint 13`);
    expect(az.items.get(first)!.fields).toMatchObject({ "System.Title": "Diseñar modelo de datos del tablero - Datos", "System.State": "En Planeación", "System.Parent": hu });
    expect(field(first, "Microsoft.VSTS.Scheduling.CompletedWork")).toBeUndefined();
    expect(field(first, "Custom.FechadeEntregaReal")).toBeUndefined();
    // El 17 de noviembre fue el primer día hábil del sprint 12 (el 16 es festivo): va al primero del 13.
    expect(String(field(first, TARGET))).toContain("2026-12-07");
    expect(field(4100, "System.IterationPath")).toBe(`${DEMO_PROJECT}\\Sprint 12`);
  });

  it("cierra una HU con sus Tasks; sin decirlo, avisa de las que quedan abiertas", async () => {
    const { preview, apply, field } = await setup(LIDER);
    expect((await preview({ accion: "cambiar", ids: [4100], estado: "cerrado" })).avisos.join()).toMatch(/3 Task\(s\) sin cerrar/);
    const p = await preview({ accion: "cambiar", ids: [4100], estado: "cerrado", con_tasks: true });
    expect((await apply(p)).ok).toBe(true);
    for (const id of [4100, 4101, 4102, 4103]) expect(field(id, "System.State")).toBe("Cerrado");
  });

  it("crea el sprint que sigue y pasa a él lo pendiente, con las fechas dentro del nuevo", async () => {
    const { az, preview, apply, field } = await setup(LIDER);
    const p = await preview({ accion: "crear_sprint" }, { accion: "mover_pendientes", hacia: "Sprint 14" });
    expect(p.blockers).toEqual([]);
    expect(p.mostrarAlUsuario[0]).toContain("Sprint 14");
    expect(p.mostrarAlUsuario[0]).toContain("2026-12-21");
    expect((await apply(p)).ok).toBe(true);
    expect(field(4102, "System.IterationPath")).toBe(`${DEMO_PROJECT}\\Sprint 14`);
    expect(String(field(4102, TARGET)) >= "2026-12-21").toBe(true);
    expect(field(4101, "System.IterationPath")).toBe(`${DEMO_PROJECT}\\Sprint 12`); // lo entregado no se mueve
    expect(az.writes().some((w) => w.path.includes("Equipo Datos/_apis/work/teamsettings"))).toBe(true);
  });

  it("cambia fechas y nombre de un sprint, y solo borra uno vacío", async () => {
    const { preview, apply } = await setup(ADMIN);
    expect((await preview({ accion: "cambiar_sprint", sprint: "Sprint 13", inicio: "2026-12-20", fin: "2026-12-10" })).blockers[0]).toMatch(/después de terminar/);
    expect((await apply(await preview({ accion: "cambiar_sprint", sprint: "Sprint 13", nombre: "Sprint 13B", fin: "2026-12-19" }))).ok).toBe(true);
    expect((await preview({ accion: "borrar_sprint", sprint: "Sprint 12" })).blockers[0]).toMatch(/tiene HU o Tasks/);
    expect((await apply(await preview({ accion: "borrar_sprint", sprint: "Sprint 13B" }))).ok).toBe(true);
    expect((await preview({ accion: "cambiar_sprint", sprint: "Sprint 13B", nombre: "X" })).blockers[0]).toMatch(/No existe el sprint/);
  });

  it("reúne varios cambios del mismo item en una escritura: mover de HU, reasignar, etiquetar, comentar", async () => {
    const { az, preview, apply, field } = await setup(ADMIN);
    const hu = (await apply(await preview({ accion: "crear_hu", titulo: "Otra HU", descripcion: "Texto." }))).resultados[0].id!;
    const before = az.writes().length;
    const p = await preview({ accion: "cambiar", ids: [4102], hu, persona: "responsable.demo@ejemplo.com" }, { accion: "cambiar", ids: [4102], etiquetas: ["Urgente"], comentario: "Sigue con esta." });
    expect(p.steps).toHaveLength(1);
    expect((await apply(p)).ok).toBe(true);
    expect(az.writes().length - before).toBe(1);
    expect(field(4102, "System.Parent")).toBe(hu);
    expect(field(4102, "System.Tags")).toBe("Equipo Datos; Urgente");
    expect(az.items.get(4102)!.relations).toHaveLength(1);
  });
});

describe("gestionar: usuario", () => {
  it("crea Tasks y refina lo suyo; HU, cierres y sprints son de su líder", async () => {
    const { preview, apply, field } = await setup(USUARIO);
    const p = await preview({ accion: "crear_task", hu: 4100, titulo: "Probar", descripcion: "Pruebas.", dia: "2026-11-25", estimado: 1 }, { accion: "cambiar", ids: [4100], descripcion: "HU refinada." });
    expect(p.blockers).toEqual([]);
    const r = await apply(p);
    expect(r.ok).toBe(true);
    expect(field(r.resultados[0].id!, "System.Parent")).toBe(4100);
    expect(String(field(4100, "System.Description"))).toContain("HU refinada.");
    for (const a of [{ accion: "crear_hu", titulo: "X" }, { accion: "clonar", ids: [4100] }, { accion: "cambiar", ids: [4102], estado: "cerrado" }, { accion: "crear_sprint" }, { accion: "borrar_sprint", sprint: "Sprint 13" }] as Action[]) {
      expect((await preview(a)).blockers[0]).toMatch(/tu líder/);
    }
    expect((await preview({ accion: "cambiar", ids: [4102], persona: "responsable.demo@ejemplo.com" })).blockers[0]).toMatch(/asignada a ti/);
  });
});

describe("escribir solo lo aprobado", () => {
  it("rechaza una huella distinta, un preview alterado o con bloqueos", async () => {
    const { az, preview, apply } = await setup(ADMIN);
    const p = await preview({ accion: "cambiar", ids: [4102], estado: "entregado" });
    await expect(apply(p, "otra")).rejects.toThrow(/huella/);
    await expect(apply({ ...p, steps: [] })).rejects.toThrow(/huella/);
    await expect(apply(await preview({ accion: "cambiar", ids: [9999], estado: "entregado" }))).rejects.toThrow(/bloqueos/);
    expect(az.writes()).toEqual([]);
  });

  it("no pisa un item que cambió después de la propuesta, y sigue con los demás", async () => {
    const { az, preview, apply, field } = await setup(ADMIN);
    const p = await preview({ accion: "cambiar", ids: [4102, 4103], etiquetas: ["Nueva"] });
    az.items.get(4102)!.rev += 1;
    const r = await apply(p);
    expect(r.ok).toBe(false);
    expect(r.resultados[0].detalle).toMatch(/Cambió en Azure/);
    expect(field(4102, "System.Tags")).toBe("Equipo Datos");
    expect(field(4103, "System.Tags")).toBe("Equipo Datos; Nueva");
  });

  it("si se pierde la respuesta al crear, encuentra lo creado y no lo repite", async () => {
    const { az, preview, apply } = await setup(ADMIN);
    const p = await preview({ accion: "crear_hu", titulo: "Una sola vez", descripcion: "Texto." });
    az.failNext({ method: "POST", path: /workitems\/\$User Story/, result: "network", when: "after" });
    expect((await apply(p)).ok).toBe(true);
    expect((await apply(p)).ok).toBe(true);
    expect([...az.items.values()].filter((i) => i.fields["System.Title"] === "Una sola vez")).toHaveLength(1);
  });

  it("no deja fechas en las descripciones ni valores fuera de los permitidos", async () => {
    const { preview } = await setup(ADMIN);
    expect((await preview({ accion: "cambiar", ids: [4102], descripcion: "Entregar el 2026-11-30." })).blockers[0]).toMatch(/no lleva fechas/);
    expect((await preview({ accion: "cambiar", ids: [4102], campos: { SubActividad: "Inventada" } })).blockers[0]).toMatch(/no es un valor permitido/);
    expect((await preview({ accion: "cambiar", ids: [4102], campos: { State: "Cerrado" } })).blockers[0]).toMatch(/su propia opción/);
  });
});

it("el mismo día hábil del sprint nuevo, y nunca antes de hoy si ya va corriendo", () => {
  const a = { id: 1, name: "A", path: "A", start: "2026-11-23", finish: "2026-12-04" };
  const b = { id: 2, name: "B", path: "B", start: "2026-12-07", finish: "2026-12-18" };
  expect(sameDayIn("2026-11-25", a, b, "2026-11-25")).toBe("2026-12-10"); // el 8 de diciembre es festivo
  expect(sameDayIn("2026-11-23", a, b, "2026-12-15")).toBe("2026-12-15");
});
