/**
 * HU con el formato del área (azure/huArea.ts y la acción crear_hu de manage.ts): título, consecutivo, Feature del servicio y
 * etiqueta del líder salen de las HU que ya hay en Azure. Un líder la pide para alguien que nunca entró a Linky; quien tiene
 * «Puedo crear HU», para sí. Todo contra el doble HTTP, con personas ficticias.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { WorkItem } from "../agent/lib/azure/client.js";
import { createFakeAzure, DEMO_ORG, DEMO_PROJECT } from "../agent/lib/azure/fakeHttp.js";
import { cecoCode, consecutiveFor, conventionOf, leaderTagFor, leaderTagsOf, matchFeature, serviceTagsOf, topicKey, usualFeature, type FeatureRef, type HuRef } from "../agent/lib/azure/huArea.js";
import { placeholderOf, previewManage, type Action, type CreateStep } from "../agent/lib/azure/manage.js";
import { applyManage } from "../agent/lib/azure/manageApply.js";
import { previewTaskCreate } from "../agent/lib/azure/tasks.js";
import { setWriteScope, type WriteScope } from "../agent/lib/azure/scope.js";
import { tempDir } from "./support/tempDir.js";

const TODAY = "2026-11-24";
const auth = { pat: "doble" };
const LUIS = { displayName: "Luis Mora Peña", uniqueName: "luis.mora@ejemplo.com" };
const ANA = { displayName: "Ana Rojas Prieto", uniqueName: "ana.rojas@ejemplo.com" };
const CARLA = { displayName: "Carla Ruiz", uniqueName: "carla.ruiz@ejemplo.com" };
const PEDRO = { displayName: "Pedro Gil", uniqueName: "pedro.gil@ejemplo.com" };
const YO = { displayName: "Persona Demo", uniqueName: "persona.demo@ejemplo.com" };
const NUEVO = { displayName: "Nora Nueva", uniqueName: "nora.nueva@ejemplo.com" };
const LIDER_LUIS: WriteScope = { role: "lider", teamTag: "LUIS MORA", team: [] };
const LIDER_ANA: WriteScope = { role: "lider", teamTag: "ANA ROJAS", team: [] };
const SPRINT = `${DEMO_PROJECT}\\Sprint 12`;

afterEach(() => setWriteScope(undefined));

const ref = (id: number, title: string, extra: Partial<HuRef> = {}): HuRef => ({ id, title, iteration: SPRINT, tags: [], assigned: null, createdBy: null, ...extra });

describe("lo que se deduce de las HU (lógica pura)", () => {
  it("formato: dígitos y mayúsculas de la mayoría; sin mayoría con formato, no hay formato", () => {
    expect(conventionOf(["HU_032_AD_421_SOPORTE", "HU_005_IN_005_RADICACIÓN", "HU_078_ID_006_TABLERO"])).toMatchObject({ formato: true, digitos: 3, mayusculas: true });
    expect(conventionOf(["HU_01_ID_211_Ajuste de nómina", "HU_02_ID_439_Automatizar", "Otra cosa"])).toMatchObject({ formato: true, digitos: 2, mayusculas: false });
    expect(conventionOf(["Tablero de cartera", "Documentación | Plan", "HU_001_AD_421_X"]).formato).toBe(false);
  });

  it("CECO de tres dígitos desde «421», «421 - PROYECTO» o «CECO 005»", () => {
    expect(cecoCode("421 - PROYECTO DEMO")).toBe("421");
    expect(cecoCode("CECO 005")).toBe("005");
    expect(cecoCode("42")).toBeUndefined();
    expect(topicKey("SOLUCIÓN DE TICKETS - S17")).toBe(topicKey("Solucion de tickets"));
  });

  it("consecutivo: el mismo tema conserva su número; uno nuevo, el siguiente al más alto del código y de la misma propuesta", () => {
    const hus = [
      { id: 10, title: "HU_032_AD_421_TRANSFERENCIA DE CONOCIMIENTO" },
      { id: 11, title: "HU_042_AD_201_GESTION DE PROYECTO" },
      { id: 12, title: "HU_093_ID_421_TABLERO" },
    ];
    expect(consecutiveFor({ hus, tipo: "AD", ceco: "421", nombre: "Transferencia de conocimiento - S22", carpeta: "Iteración 2026" })).toMatchObject({ numero: 32, continua: 10 });
    const nuevo = consecutiveFor({ hus, tipo: "AD", ceco: "421", nombre: "Gestión del cambio", carpeta: "Iteración 2026" });
    expect(nuevo).toMatchObject({ numero: 43 });
    expect(nuevo.razon).toContain("el más alto es 42 (#11)");
    expect(consecutiveFor({ hus, tipo: "AD", ceco: "421", nombre: "Otra", carpeta: "Iteración 2026", reservados: [43] }).numero).toBe(44);
    expect(consecutiveFor({ hus, tipo: "CO", ceco: "242", nombre: "Otra", carpeta: "Iteración 2026" })).toMatchObject({ numero: 1 });
  });

  it("Feature por nombre del servicio: sin tildes ni guiones; con empate, se pregunta", () => {
    const fs: FeatureRef[] = [
      { id: 1, title: "FSW_ADMINISTRACIÓN_Y_MONITOREO_DE_BASES_DE_DATOS", owner: null },
      { id: 2, title: "FSW_BACKUPS_Y_RESTAURACIÓN_DE_BASES_DE_DATOS", owner: null },
      { id: 3, title: "FSW_INTELIGENCIA_DE_NEGOCIOS_BI", owner: null },
    ];
    expect(matchFeature(fs, "administracion y monitoreo").feature?.id).toBe(1);
    expect(matchFeature(fs, "inteligencia de negocios").feature?.id).toBe(3);
    expect(matchFeature(fs, "#2").feature?.id).toBe(2);
    const tie = matchFeature(fs, "bases de datos");
    expect(tie.feature).toBeUndefined();
    expect(tie.opciones.map((f) => f.id)).toEqual([1, 2]);
    expect(matchFeature(fs, "ventas").opciones).toEqual([]);
  });

  it("etiqueta del líder: la de sus HU en el servicio, luego las suyas, las del servicio y la de quien lleva la Feature", () => {
    const f: FeatureRef = { id: 1, title: "FSW_BASES", owner: LUIS };
    const lideres = leaderTagsOf([ref(5, "HU_001_AD_421_X", { tags: ["ANA ROJAS", "AD"], createdBy: ANA })], [f]);
    expect(lideres).toEqual(["ANA ROJAS"]);
    const candidatas = ["LUIS MORA", "ANA ROJAS"];
    const persona = [ref(7, "A", { tags: ["ANA ROJAS"], parent: 9 }), ref(8, "B", { tags: ["LUIS MORA"], parent: 1 })];
    expect(leaderTagFor({ candidatas, persona, servicio: [], feature: f })).toMatchObject({ tag: "LUIS MORA", origen: expect.stringContaining("en FSW_BASES") });
    expect(leaderTagFor({ candidatas, persona: persona.slice(0, 1), servicio: [], feature: f })).toMatchObject({ tag: "ANA ROJAS", origen: expect.stringContaining("sus HU anteriores") });
    expect(leaderTagFor({ candidatas, persona: [], servicio: [ref(9, "C", { tags: ["ANA ROJAS"] })], feature: f }).tag).toBe("ANA ROJAS");
    expect(leaderTagFor({ candidatas, persona: [], servicio: [], feature: f })).toMatchObject({ tag: "LUIS MORA", origen: "la de quien lleva FSW_BASES" });
    expect(leaderTagFor({ candidatas, persona: [], servicio: [], feature: { ...f, owner: null } }).tag).toBeUndefined();
  });

  it("etiquetas del servicio: las que repite la mayoría (tres o más), sin las de líder; Feature habitual de la persona", () => {
    const hus = [1, 2, 3, 4].map((i) => ref(i, `HU_00${i}_AD_421_X${i}`, { tags: i < 4 ? ["AD", "LUIS MORA"] : ["LUIS MORA"], parent: 1 }));
    expect(serviceTagsOf(hus, ["LUIS MORA"])).toEqual(["AD"]);
    expect(serviceTagsOf(hus.slice(0, 2), ["LUIS MORA"])).toEqual([]);
    const fs: FeatureRef[] = [{ id: 1, title: "F1", owner: null }, { id: 2, title: "F2", owner: null }];
    expect(usualFeature([...hus, ref(9, "HU_009_ID_421_Y", { parent: 2 })], fs)?.feature.id).toBe(1);
    expect(usualFeature([ref(9, "Y", { parent: 2 }), ref(8, "Z", { parent: 1 })], fs)).toBeUndefined();
  });

  it("un texto obligatorio se hereda solo si es una marca corta repetida en temas distintos", () => {
    const w = (id: number, title: string, v: string): WorkItem => ({ id, rev: 1, fields: { "System.Title": title, "Custom.Rol": v } });
    expect(placeholderOf([w(1, "HU_001_AD_421_A", "Refinar!"), w(2, "HU_002_AD_421_B", "Refinar!"), w(3, "HU_003_AD_421_C", "Otro")], "Custom.Rol")?.value).toBe("Refinar!");
    // Las copias de una HU de un sprint a otro repiten su contenido: no es una marca del equipo.
    expect(placeholderOf([w(1, "HU_001_AD_421_A", "Analista"), w(2, "HU_001_AD_421_A - S2", "Analista")], "Custom.Rol")).toBeUndefined();
    expect(placeholderOf([w(1, "HU_001_AD_421_A", "x".repeat(60)), w(2, "HU_002_AD_421_B", "x".repeat(60))], "Custom.Rol")).toBeUndefined();
  });
});

async function setup(scope: WriteScope | null) {
  setWriteScope(scope);
  const az = createFakeAzure({
    iterations: [
      { name: "Sprint 12", start: "2026-11-16", finish: "2026-12-04" },
      { name: "Sprint 13", start: "2026-12-07", finish: "2026-12-18" },
    ],
    identities: [LUIS, ANA, CARLA, PEDRO, NUEVO].map((p) => ({ displayName: p.displayName, mail: p.uniqueName })),
  });
  const link = (rel: string, id: number) => ({ rel: `System.LinkTypes.Hierarchy-${rel}`, url: `${DEMO_ORG}/_apis/wit/workItems/${id}` });
  const feature = (id: number, title: string, owner: typeof LUIS, kids: number[]) =>
    az.items.set(id, { id, rev: 1, fields: { "System.WorkItemType": "Feature", "System.TeamProject": DEMO_PROJECT, "System.Title": title, "System.State": "En Curso", "System.AssignedTo": owner, "System.IterationPath": DEMO_PROJECT }, relations: kids.map((k) => link("Forward", k)) });
  const hu = (id: number, title: string, who: typeof LUIS, tags: string, parent: number, by = LUIS) =>
    az.items.set(id, {
      id,
      rev: 1,
      fields: { "System.WorkItemType": "User Story", "System.TeamProject": DEMO_PROJECT, "System.Title": title, "System.State": "En Curso", "System.IterationPath": SPRINT, "System.AreaPath": `${DEMO_PROJECT}\\Datos`, "System.AssignedTo": who, "System.Tags": tags, "System.Parent": parent, "System.CreatedBy": by },
      relations: [link("Reverse", parent)],
    });
  feature(9001, "FSW_ADMINISTRACIÓN_DE_BASES", LUIS, [9103, 9102, 9101]);
  feature(9002, "FSW_TABLEROS_DE_NEGOCIO", ANA, [9204, 9203, 9202, 9201]);
  feature(9003, "FSW_GOBIERNO_DE_DATOS", ANA, []);
  hu(9101, "HU_041_AD_421_SOPORTE DE BASES", CARLA, "LUIS MORA; AD", 9001);
  hu(9102, "HU_042_AD_005_RESPALDOS", PEDRO, "LUIS MORA; AD", 9001);
  hu(9103, "HU_042_AD_421_SOPORTE DE BASES - S12", CARLA, "LUIS MORA; AD", 9001);
  hu(9201, "HU_007_ID_421_TABLERO DE VENTAS", PEDRO, "ANA ROJAS; ID", 9002, ANA);
  hu(9202, "HU_008_ID_005_TABLERO DE COSTOS", PEDRO, "ANA ROJAS; ID", 9002, ANA);
  hu(9203, "HU_009_ID_421_TABLERO DE RIESGOS", PEDRO, "ANA ROJAS; ID", 9002, ANA);
  hu(9204, "HU_010_ID_421_TABLERO DE GASTOS", YO, "ANA ROJAS; ID", 9002, ANA);
  const dataDir = await tempDir("linky-hu-area-");
  const preview = (...actions: Action[]) => previewManage(actions, { organizationUrl: DEMO_ORG, auth, fetchImpl: az.fetch, scope, todayYmd: TODAY, project: DEMO_PROJECT });
  const creates = (p: Awaited<ReturnType<typeof preview>>) => p.steps.filter((s): s is CreateStep => s.kind === "create");
  return { az, preview, creates, dataDir, apply: (p: Awaited<ReturnType<typeof preview>>) => applyManage(p, { approved: true, snapshot: p.snapshotHash }, { auth, scope, fetchImpl: az.fetch, dataDir }) };
}

describe("un líder crea HU con el formato del área para alguien de su equipo", () => {
  it("varias HU en una sola vista previa: título, consecutivo, Feature y etiqueta salen de Azure, aunque la persona no use Linky", async () => {
    const { az, preview, creates, apply } = await setup(LIDER_LUIS);
    const p = await preview(
      { accion: "crear_hu", titulo: "Afinamiento de consultas", descripcion: "Mejorar los tiempos de respuesta.", ceco: "421 - PROYECTO DEMO", persona: CARLA.uniqueName },
      { accion: "crear_hu", titulo: "Soporte de bases", descripcion: "Soporte del sprint.", ceco: "421", persona: CARLA.uniqueName, servicio: "administración" },
      { accion: "crear_hu", titulo: "Monitoreo nocturno", descripcion: "Revisar las alertas de la noche.", ceco: "005", persona: PEDRO.uniqueName, servicio: "administracion de bases" },
    );
    expect(p.blockers).toEqual([]);
    const c = creates(p);
    expect(c.map((s) => s.fields["System.Title"])).toEqual(["HU_043_AD_421_AFINAMIENTO DE CONSULTAS", "HU_042_AD_421_SOPORTE DE BASES", "HU_044_AD_005_MONITOREO NOCTURNO"]);
    expect(c.map((s) => s.parentId)).toEqual([9001, 9001, 9001]);
    expect(c.map((s) => s.fields["System.AssignedTo"])).toEqual([CARLA.uniqueName, CARLA.uniqueName, PEDRO.uniqueName]);
    expect(c.map((s) => s.fields["System.Tags"])).toEqual(["LUIS MORA; AD", "LUIS MORA; AD", "LUIS MORA; AD"]);
    expect(c.every((s) => s.fields["System.IterationPath"] === SPRINT)).toBe(true);
    expect(p.mostrarAlUsuario[0]).toContain("etiqueta LUIS MORA: la de sus HU en FSW_ADMINISTRACIÓN_DE_BASES (2 de 2)");
    // Sin servicio: el de sus HU, dicho para que lo confirme; y cada consecutivo nuevo con su razón.
    expect(p.avisos.some((x) => /va bajo #9001 FSW_ADMINISTRACIÓN_DE_BASES, donde Carla Ruiz tiene 2 de sus últimas 2 HU/.test(x))).toBe(true);
    expect(p.avisos.some((x) => /consecutivo 043, el siguiente de AD en Proyecto Demo: el más alto es 42/.test(x))).toBe(true);
    expect(p.avisos.some((x) => /consecutivo 042, el de #9103/.test(x))).toBe(true);
    expect(p.avisos.some((x) => /consecutivo 044, .* en esta misma propuesta va hasta 43/.test(x))).toBe(true);

    const r = await apply(p);
    expect(r.ok).toBe(true);
    const made = [...az.items.values()].find((w) => w.fields["System.Title"] === "HU_043_AD_421_AFINAMIENTO DE CONSULTAS")!;
    expect(made.fields).toMatchObject({ "System.AssignedTo": CARLA.uniqueName, "System.Tags": "LUIS MORA; AD", "System.Parent": 9001 });
  });

  it("si sus HU llevan la etiqueta de otro líder, la crea con esa y lo dice; con su etiqueta pedida, va con la suya", async () => {
    const { preview, creates } = await setup(LIDER_ANA);
    const p = await preview({ accion: "crear_hu", titulo: "Afinamiento de consultas", descripcion: "Mejorar tiempos.", ceco: "421", persona: CARLA.uniqueName });
    expect(p.blockers).toEqual([]);
    expect(creates(p)[0].fields["System.Tags"]).toBe("LUIS MORA; AD");
    expect(p.avisos.join(" ")).toMatch(/Carla Ruiz trabaja con la etiqueta «LUIS MORA» \(la de sus HU en FSW_ADMINISTRACIÓN_DE_BASES.*no con la tuya \(«ANA ROJAS»\): la HU va con «LUIS MORA»/);
    const q = await preview({ accion: "crear_hu", titulo: "Afinamiento de consultas", descripcion: "Mejorar tiempos.", ceco: "421", persona: CARLA.uniqueName, etiquetas: ["ANA ROJAS"] });
    expect(q.blockers).toEqual([]);
    expect(creates(q)[0].fields["System.Tags"]).toBe("ANA ROJAS; AD");
  });

  it("alguien sin HU todavía: la etiqueta del servicio; una Feature sin HU necesita el código, y la etiqueta es la de quien la lleva", async () => {
    const { preview, creates } = await setup(LIDER_ANA);
    const p = await preview({ accion: "crear_hu", titulo: "Tablero de cartera", descripcion: "Estado de la cartera.", ceco: "421", persona: NUEVO.uniqueName, servicio: "tableros" });
    expect(p.blockers).toEqual([]);
    expect(creates(p)[0].fields).toMatchObject({ "System.Title": "HU_011_ID_421_TABLERO DE CARTERA", "System.Tags": "ANA ROJAS; ID", "System.AssignedTo": NUEVO.uniqueName });
    expect(p.mostrarAlUsuario[0]).toContain("etiqueta ANA ROJAS: la de las HU de FSW_TABLEROS_DE_NEGOCIO (4 de 4)");

    const sinCodigo = await preview({ accion: "crear_hu", titulo: "Glosario", descripcion: "Términos del área.", ceco: "421", persona: NUEVO.uniqueName, servicio: "gobierno" });
    expect(sinCodigo.blockers.join(" ")).toMatch(/falta el código de servicio \(las HU de #\d+ FSW_GOBIERNO_DE_DATOS aún no lo traen; en el proyecto se usan/);
    const conCodigo = await preview({ accion: "crear_hu", titulo: "Glosario", descripcion: "Términos del área.", ceco: "421", persona: NUEVO.uniqueName, servicio: "gobierno", tipo: "gd" });
    expect(conCodigo.blockers).toEqual([]);
    expect(creates(conCodigo)[0].fields).toMatchObject({ "System.Title": "HU_001_GD_421_GLOSARIO", "System.Tags": "ANA ROJAS" });
    expect(conCodigo.mostrarAlUsuario[0]).toContain("la de quien lleva FSW_GOBIERNO_DE_DATOS");
  });

  it("solo pregunta lo que no puede deducir: CECO, servicio ambiguo o una persona que no está en Azure", async () => {
    const { preview } = await setup(LIDER_LUIS);
    const sinCeco = await preview({ accion: "crear_hu", titulo: "Respaldo semanal", descripcion: "Respaldo.", persona: PEDRO.uniqueName, servicio: "administración" });
    expect(sinCeco.blockers).toEqual(["Para «Respaldo semanal» falta el CECO (sus HU recientes usan 421 (2), 005 (2))."]);
    const ambiguo = await preview({ accion: "crear_hu", titulo: "Respaldo semanal", descripcion: "Respaldo.", ceco: "421", persona: PEDRO.uniqueName, servicio: "fsw" });
    expect(ambiguo.blockers.join(" ")).toMatch(/calza con varias Features .*#9003 FSW_GOBIERNO_DE_DATOS.*¿Cuál es\?/);
    const nadie = await preview({ accion: "crear_hu", titulo: "Respaldo semanal", descripcion: "Respaldo.", ceco: "421", persona: "nadie.aqui@ejemplo.com", servicio: "administración" });
    expect(nadie.blockers.join(" ")).toMatch(/No encontré a «nadie.aqui@ejemplo.com» en Azure/);
    // Sin CECO ni servicio, en un proyecto con formato: no bloquea, pero dice cómo se arma.
    const suelta = await preview({ accion: "crear_hu", titulo: "Historia suelta", descripcion: "Algo." });
    expect(suelta.blockers).toEqual([]);
    expect(suelta.avisos.some((x) => /se titulan como «HU_/.test(x))).toBe(true);
  });

  it("el consecutivo que fija la persona manda y no se pregunta", async () => {
    const { preview, creates } = await setup(LIDER_LUIS);
    const p = await preview({ accion: "crear_hu", titulo: "Respaldo semanal", descripcion: "Respaldo.", ceco: "421", persona: PEDRO.uniqueName, servicio: "administración", consecutivo: 50 });
    expect(creates(p)[0].fields["System.Title"]).toBe("HU_050_AD_421_RESPALDO SEMANAL");
    expect(p.avisos.some((x) => /consecutivo/.test(x))).toBe(false);
  });
});

describe("una Task nueva bajo una HU lleva la etiqueta de líder de la HU", () => {
  const task = (hu: number, extra: Partial<Action> = {}): Action => ({ accion: "crear_task", hu, titulo: "Revisar índices", descripcion: "Índices revisados.", dia: "2026-11-25", estimado: 1, como: 4102, ...extra });

  it("sin que nadie la pida ni esté configurada; las demás etiquetas de la HU no pasan", async () => {
    const { az, preview, creates, apply } = await setup({ role: "usuario", team: [] });
    const p = await preview(task(9204), task(9204, { etiquetas: ["Urgente"] }));
    expect(p.blockers).toEqual([]);
    expect(creates(p).map((s) => s.fields["System.Tags"])).toEqual(["ANA ROJAS", "Urgente; ANA ROJAS"]);
    const r = await apply(p);
    expect(r.ok).toBe(true);
    expect(az.items.get(r.resultados[0].id!)!.fields["System.Tags"]).toBe("ANA ROJAS");
  });

  it("si ya lleva la de un líder, no se le suma otra; una HU sin etiqueta de líder no inventa ninguna", async () => {
    const { az, preview, creates } = await setup({ role: "usuario", team: [], leaderTags: ["LUIS MORA", "ANA ROJAS"] });
    expect(creates(await preview(task(9204, { etiquetas: ["LUIS MORA"] })))[0].fields["System.Tags"]).toBe("LUIS MORA");
    az.items.get(9204)!.fields["System.Tags"] = "ID";
    expect(creates(await preview(task(9204)))[0].fields["System.Tags"]).toBeUndefined();
  });

  it("también al crearla con la vista previa de una sola Task", async () => {
    const { az } = await setup(null);
    const p = await previewTaskCreate({ parentId: 9204, title: "Revisar índices", description: "Índices revisados.", targetDate: "2026-11-25" }, { organizationUrl: DEMO_ORG, auth, fetchImpl: az.fetch, dateYmd: TODAY } as never);
    expect(JSON.stringify(p)).toContain("ANA ROJAS");
    expect(JSON.stringify(p)).not.toContain("ANA ROJAS; ID");
  });
});

describe("«Puedo crear HU»: la persona crea la suya con el mismo formato", () => {
  it("con el permiso en ese proyecto, sí; sin él, se le dice que es de su líder", async () => {
    const place = { organizationUrl: DEMO_ORG, project: DEMO_PROJECT };
    const { preview, creates } = await setup({ role: "usuario", team: [], huProjects: [place] });
    const p = await preview({ accion: "crear_hu", titulo: "Tablero de cartera", descripcion: "Estado de la cartera.", ceco: "421", servicio: "tableros" });
    expect(p.blockers).toEqual([]);
    expect(creates(p)[0].fields).toMatchObject({ "System.Title": "HU_011_ID_421_TABLERO DE CARTERA", "System.AssignedTo": YO.uniqueName, "System.Tags": "ANA ROJAS; ID" });
    const sin = await setup({ role: "usuario", team: [] });
    expect((await sin.preview({ accion: "crear_hu", titulo: "Tablero de cartera", descripcion: "x", ceco: "421", servicio: "tableros" })).blockers.join(" ")).toMatch(/le corresponde a tu líder/);
  });
});

describe("clonar una HU del área al sprint siguiente", () => {
  it("conserva el título (con el sprint nuevo al final), la Feature, las etiquetas y la persona, aunque no esté en Linky", async () => {
    const { az, preview, creates, apply } = await setup(LIDER_LUIS);
    const p = await preview({ accion: "clonar", ids: [9103], sprint: "siguiente" });
    expect(p.blockers).toEqual([]);
    const [c] = creates(p);
    expect(c.fields).toMatchObject({ "System.Title": "HU_042_AD_421_SOPORTE DE BASES - S13", "System.IterationPath": `${DEMO_PROJECT}\\Sprint 13`, "System.Tags": "LUIS MORA; AD" });
    expect(c.parentId).toBe(9001);
    const r = await apply(p);
    expect(r.ok).toBe(true);
    const made = az.items.get(r.resultados[0].id!)!;
    expect(made.fields).toMatchObject({ "System.Title": "HU_042_AD_421_SOPORTE DE BASES - S13", "System.Parent": 9001, "System.Tags": "LUIS MORA; AD", "System.AssignedTo": CARLA.uniqueName });
    // El original se queda en su sprint.
    expect(az.items.get(9103)!.fields["System.IterationPath"]).toBe(SPRINT);
  });
});
