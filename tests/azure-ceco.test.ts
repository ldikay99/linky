import { describe, expect, it } from "vitest";
import { areaCecoFromProject, checkHuTitle, parseHuTitle, proposeCeco } from "../agent/lib/azure/ceco.js";
import { checkHuCeco, projectCodesForTopic } from "../agent/lib/azure/cecoHus.js";
import { buildAlerts } from "../agent/lib/alerts/alerts.js";
import { previewDayChanges } from "../agent/lib/apply/preview.js";
import { createEmptyProfile } from "../agent/lib/profile/store.js";
import type { AzureClient } from "../agent/lib/azure/client.js";
import type { DayPlan } from "../agent/lib/types.js";

const PROJECT = "242 - INGENIERIA DE DATOS";
const ORG = "https://dev.azure.com/EjemploOrg";
// HU reales del área (los títulos del encargo) y las dos mal puestas por Linky.
const HUS: Array<[number, string, number]> = [
  [10, "HU_032_AD_005_MIGRACION DE SGDEA", 0],
  [11, "HU_006_IN_005_INTEGRACION SGDEA", 0],
  [12, "HU_078_ID_006_INDICADORES CRM", 0],
  [13, "HU_078_ID_242_PROYECTOS INTERNOS DE DATA", 0],
  [14, "HU_079_ID_006_TABLERO CRM", 0],
  [20, "HU_032_CO_242_242_LINKY", 3],
  [21, "HU_033_CO_243_242_VERA", 2],
];

/** Doble mínimo de Azure: consulta WIQL de HU y lectura por lote. */
function stubAzure() {
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.pathname.endsWith("/wiql")) {
      const q = String(body.query);
      const words = [...q.matchAll(/CONTAINS '([^']+)'/g)].map((m) => m[1]);
      const topic = words.filter((w) => w !== "HU_");
      const ids = HUS.filter(([, t]) => topic.every((w) => t.toLowerCase().includes(w.toLowerCase()))).map(([id]) => ({ id }));
      return json({ workItems: ids });
    }
    if (url.pathname.endsWith("/workitemsbatch")) {
      return json({
        value: (body.ids as number[]).map((id) => {
          const h = HUS.find(([i]) => i === id)!;
          return { id, rev: 1, fields: { "System.Title": h[1], "System.State": "En Curso", "System.TeamProject": PROJECT, "System.IterationPath": `${PROJECT}\\Sprint 12`, "System.WorkItemType": "User Story", "System.CreatedBy": "Persona" } };
        }),
      });
    }
    if (url.pathname.includes("/workitemtypes/")) return json({ value: [{ name: "En Curso", category: "InProgress" }] });
    return json({ message: "no soportada" });
  }) as typeof fetch;
  return fetchImpl;
}

describe("título de HU y CECO", () => {
  it("reconoce HU_<n>_<TIPO>_<CECO>_<NOMBRE> y el código del área", () => {
    expect(parseHuTitle("HU_032_AD_005_MIGRACION")).toEqual({ numero: "032", tipo: "AD", codigo: "005", resto: "MIGRACION" });
    expect(parseHuTitle("HU_078_ID_242_PROYECTOS INTERNOS")).toMatchObject({ codigo: "242" });
    expect(areaCecoFromProject(PROJECT)).toBe("242");
    expect(areaCecoFromProject("Proyecto Demo")).toBeUndefined();
  });

  it("marca el código repetido y propone el título corregido", () => {
    const ctx = { area: "242", conocidos: ["005", "006", "242"] };
    const dup = checkHuTitle("HU_032_CO_242_242_LINKY", ctx);
    expect(dup.problemas.join()).toMatch(/Dos códigos seguidos \(242 y 242\)/);
    expect(dup.corregido).toBe("HU_032_CO_242_LINKY");
    const wrong = checkHuTitle("HU_033_CO_243_242_VERA", ctx);
    expect(wrong.problemas.join()).toMatch(/Dos códigos seguidos \(243 y 242\)/);
    expect(wrong.corregido).toBe("HU_033_CO_242_VERA");
    expect(checkHuTitle("HU_033_CO_242_VERA", ctx).problemas).toEqual([]);
    expect(checkHuTitle("HU_078_ID_006_INDICADORES CRM", ctx).problemas).toEqual([]);
  });

  it("un CECO que no aparece en otras HU ni es el del área se avisa; un título sin formato también", () => {
    const r = checkHuTitle("HU_040_CO_243_VERA", { area: "242", conocidos: ["005", "006"] });
    expect(r.problemas.join()).toMatch(/CECO 243 no aparece en ninguna otra HU del proyecto ni es el código del área \(242\)/);
    expect(checkHuTitle("PQRD - Radicación", {}).formato).toBe(false);
  });

  it("propuesta: interno → código del área; cliente → el de sus HU previas; sin previas → área con aviso", () => {
    expect(proposeCeco({ area: "242", interno: true, previas: [{ codigo: "005", id: 1 }] })).toMatchObject({ codigo: "242", origen: expect.stringMatching(/trabajo interno/) });
    expect(proposeCeco({ area: "242", previas: [{ codigo: "005", id: 1 }, { codigo: "005", id: 2 }, { codigo: "006", id: 3 }] })).toMatchObject({ codigo: "005", origen: expect.stringMatching(/distinto al del área \(242\)/) });
    expect(proposeCeco({ area: "242", previas: [] }).origen).toMatch(/sin HU previas/);
    expect(proposeCeco({ previas: [] }).codigo).toBeUndefined();
  });
});

describe("azure ceco --topic con las HU del área", () => {
  it("Linky/Vera (interno): propone 242, ignora las HU malformadas y explica de dónde sale", async () => {
    const r = await projectCodesForTopic({ organizationUrl: ORG, auth: { pat: "x" }, topic: "LINKY", project: PROJECT, interno: true, fetchImpl: stubAzure() });
    expect(r.codigoArea).toBe("242");
    expect(r.propuesta).toMatchObject({ codigo: "242" });
    expect(r.propuesta.origen).toMatch(/proyecto de Azure \(242\)/);
    expect(r.codigos).toEqual([]);
    expect(r.malformadas).toEqual([expect.objectContaining({ id: 20, tituloCorregido: "HU_032_CO_242_LINKY" })]);
    expect(r.avisos.join("\n")).toMatch(/#20 «HU_032_CO_242_242_LINKY» → HU_032_CO_242_LINKY/);
  });

  it("sin --internal y sin HU válidas del tema, el código del área sale con la advertencia de preguntar si es de cliente", async () => {
    const r = await projectCodesForTopic({ organizationUrl: ORG, auth: { pat: "x" }, topic: "VERA", project: PROJECT, fetchImpl: stubAzure() });
    expect(r.propuesta.codigo).toBe("242");
    expect(r.propuesta.origen).toMatch(/si es para un cliente, preguntar su CECO/);
    expect(r.malformadas[0]).toMatchObject({ id: 21, tituloCorregido: "HU_033_CO_242_VERA" });
  });

  it("tema de cliente: el código de sus HU previas (005 = SGDEA), avisando que es distinto al del área", async () => {
    const r = await projectCodesForTopic({ organizationUrl: ORG, auth: { pat: "x" }, topic: "SGDEA", project: PROJECT, fetchImpl: stubAzure() });
    expect(r.propuesta.codigo).toBe("005");
    expect(r.codigos).toEqual([{ codigo: "005", hus: expect.arrayContaining([expect.objectContaining({ id: 10 }), expect.objectContaining({ id: 11 })]) }]);
    expect(r.avisos.join("\n")).toMatch(/CECO 005, distinto al del área \(242\)/);
    expect(r.malformadas).toEqual([]);
  });
});

describe("regla del área: HU con código mal formado o CECO que no corresponde", () => {
  it("alerts y doctor reciben el hallazgo con el título corregido y su arreglo", async () => {
    // La persona tiene Tasks en las HU 20 y 21 (las dos mal puestas) y en la 12 (bien).
    const base = stubAzure();
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.pathname.endsWith("/wiql") && /WorkItemType\] = 'Task'/.test(String(body.query))) return new Response(JSON.stringify({ workItems: [{ id: 901 }, { id: 902 }, { id: 903 }] }), { status: 200 });
      if (url.pathname.endsWith("/wiql") && /\[System\.IterationPath\] IN/.test(String(body.query))) return new Response(JSON.stringify({ workItems: [{ id: 12 }, { id: 20 }, { id: 21 }] }), { status: 200 });
      if (url.pathname.endsWith("/workitemsbatch") && (body.ids as number[]).some((i) => i >= 900)) {
        const parent = (i: number) => ({ 901: 20, 902: 21, 903: 12 })[i as 901]!;
        return new Response(JSON.stringify({ value: (body.ids as number[]).map((id) => ({ id, rev: 1, fields: { "System.Parent": parent(id), "System.IterationPath": `${PROJECT}\\Sprint 12` } })) }), { status: 200 });
      }
      return base(input, init);
    }) as typeof fetch;
    const found = await checkHuCeco({ organizationUrl: ORG, auth: { pat: "x" }, fetchImpl });
    expect(found).toHaveLength(1);
    expect(found[0].hus.map((h) => [h.id, h.tituloCorregido]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [20, "HU_032_CO_242_LINKY"],
      [21, "HU_033_CO_242_VERA"],
    ]);
    expect(found[0].arreglo).toMatch(/azure ceco --topic/);
    const alerts = buildAlerts({ todayYmd: "2026-11-27", nowHHmm: "10:00", laborableHoy: true, pats: [], tareasEnCurso: [], reglasSprint: found.map((f) => ({ ...f, codigo: f.codigo })) });
    expect(alerts.find((a) => /centro de costo/.test(a.mensaje))).toMatchObject({ area: "azure", accion: expect.stringMatching(/refinar HU|responsable/) });
  });
});

describe("crear HU desde el plan del día: valida el título", () => {
  const client = { getProcessMeta: async () => ({ workItemType: "User Story", fields: [], states: [], transitions: [] }), getWorkItem: async () => ({ id: 1, rev: 1, fields: {} }) } as unknown as AzureClient;
  const profile = createEmptyProfile({
    azure: { organizationUrl: ORG, project: PROJECT, defaultTags: [] },
    workContext: { occupation: "Analista de datos", projectContext: "Producto interno" },
    responsibility: {},
  });
  profile.huCreation = "user_or_ai_with_approval";
  const plan = (title: string): DayPlan =>
    ({ date: "2026-11-24", missingQuestions: [], activities: [{ id: "a1", kind: "planned", title, shortDescription: "x", workItemType: "User Story", evidenceLinks: [], meetingOrCallLinks: [], evidenceImages: [] }] }) as unknown as DayPlan;

  it("bloquea el doble código y avisa si el CECO no es el del área", async () => {
    const dup = await previewDayChanges(profile, plan("HU_032_CO_242_242_LINKY"), client, { allowHuCreate: true });
    expect(dup.changes).toEqual([]);
    expect(dup.humanSummary.join("\n")).toMatch(/No se crea HU "HU_032_CO_242_242_LINKY": Dos códigos seguidos.*HU_032_CO_242_LINKY/);
    const other = await previewDayChanges(profile, plan("HU_040_CO_243_VERA"), client, { allowHuCreate: true });
    expect(other.humanSummary.join("\n")).toMatch(/Aviso HU "HU_040_CO_243_VERA": El CECO 243/);
    const ok = await previewDayChanges(profile, plan("HU_040_CO_242_VERA"), client, { allowHuCreate: true });
    expect(ok.humanSummary.join("\n")).not.toMatch(/Aviso HU|No se crea HU/);
  });
});
