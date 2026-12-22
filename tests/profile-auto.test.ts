/**
 * El perfil se arma solo (agent/lib/profile/auto.ts): se deduce de Azure al conectarlo o cuando un comando lo necesita,
 * nunca cambia lo que la persona puso a mano y solo un token que falta o no sirve lo impide. Sin red: Azure es simulado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerAzureOrg, saveOrgPat, setPrimaryAzureOrg } from "../agent/lib/azure/orgs.js";
import { argvHelpers } from "../agent/lib/cli/args.js";
import { runDoctor } from "../agent/lib/cli/doctorCmd.js";
import { runProfile } from "../agent/lib/cli/profileCmd.js";
import { TOOLS } from "../agent/lib/mcp/tools.js";
import { ensureProfile, patReminderOf, pendingProfile, profileOrNull, profileView, setProfile } from "../agent/lib/profile/auto.js";
import { deduceFromAzure } from "../agent/lib/profile/deduce.js";
import { createEmptyProfile, loadProfile, projectOf, saveProfile } from "../agent/lib/profile/store.js";
import { loadRiporProfile, saveRiporProfile } from "../agent/lib/ripor/profileStore.js";
import { emptyRiporProfile } from "../agent/lib/ripor/setup.js";
import { resolveRiporSecretStore } from "../agent/lib/ripor/http/session.js";
import { tempDir } from "./support/tempDir.js";

const ORG = "https://dev.azure.com/OrgPrueba";
const OTRA = "https://dev.azure.com/OtraOrg";
const ME = { id: "1", displayName: "Persona Prueba", uniqueName: "persona@empresa.co" };
const OTHER = { id: "2", displayName: "Otra Persona", uniqueName: "otra@empresa.co" };

type Item = { id: number; type?: string; project: string; changedBy?: typeof ME; mine?: boolean; tags?: string; parent?: number; title?: string };
type World = { items: Item[]; projects: Array<{ name: string; description?: string }>; status?: number; down?: boolean; calls: number };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Azure con los items del más al menos reciente, por organización. */
function azure(worlds: Record<string, World>) {
  return (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const w = worlds[Object.keys(worlds).find((o) => u.startsWith(o))!];
    w.calls++;
    if (w.down) throw new TypeError("fetch failed");
    if (w.status) return json({ message: "no" }, w.status);
    if (u.includes("connectionData")) return json({ authenticatedUser: { id: ME.id, providerDisplayName: ME.displayName, properties: { Account: { $value: ME.uniqueName } } } });
    if (u.includes("/_apis/projects")) return json({ value: w.projects });
    const body = JSON.parse(String(init?.body)) as { query?: string; ids?: number[] };
    if (u.includes("/wiql")) {
      const tasksOnly = body.query!.includes("[System.WorkItemType] = 'Task'");
      return json({ workItems: w.items.filter((i) => (tasksOnly ? i.type !== "User Story" && i.mine !== false : true)).map((i) => ({ id: i.id })) });
    }
    return json({
      value: w.items
        .filter((i) => body.ids!.includes(i.id))
        .map((i) => ({ id: i.id, rev: 1, fields: { "System.TeamProject": i.project, "System.WorkItemType": i.type ?? "Task", "System.Title": i.title ?? `Item ${i.id}`, "System.ChangedBy": i.changedBy ?? ME, ...(i.tags ? { "System.Tags": i.tags } : {}), ...(i.parent ? { "System.Parent": i.parent } : {}) } })),
    });
  }) as typeof fetch;
}
const world = (over: Partial<World> = {}): World => ({
  items: [
    { id: 1, project: "Nuevo", tags: "LIDER UNO", parent: 90 },
    { id: 2, project: "Nuevo", tags: "LIDER UNO", parent: 90 },
    ...[3, 4, 5, 6].map((id) => ({ id, project: "Viejo", tags: "LIDER DOS" })),
    { id: 90, type: "User Story", project: "Nuevo", title: "HU_001_ID_242_TABLERO_DE_SOLICITUDES - S20" },
  ],
  projects: [{ name: "Aparte" }, { name: "Nuevo" }, { name: "Viejo" }],
  calls: 0,
  ...over,
});

/** Cuenta con Azure conectado y sin perfil: lo que deja `azure connect` o una cuenta que nunca lo completó. */
async function account(w: World, others: Record<string, World> = {}, pat = "x".repeat(52)) {
  const dataDir = await tempDir("linky-perfil-");
  const store = await resolveRiporSecretStore();
  await saveOrgPat(store, ORG, pat);
  await registerAzureOrg({ organizationUrl: ORG, auth: "pat" }, { primary: true, dataDir });
  for (const o of Object.keys(others)) {
    await saveOrgPat(store, o, "y".repeat(52));
    await registerAzureOrg({ organizationUrl: o, auth: "pat" }, { dataDir });
  }
  return { dataDir, fetchImpl: azure({ [ORG]: w, ...others }) };
}

beforeEach(() => {
  vi.stubEnv("LINKY_SECRET_BACKEND", "session");
  return () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  };
});

describe("perfil automático", () => {
  it("se arma y se guarda al pedirlo: el proyecto es el de su actividad más reciente, no el que tiene más Tasks", async () => {
    const w = world();
    const { dataDir, fetchImpl } = await account(w);
    const p = await ensureProfile(dataDir, { fetchImpl });
    expect(profileView(p)).toMatchObject({ organizacion: ORG, proyecto: "Nuevo", nombre: ME.displayName, cuenta: ME.uniqueName, etiqueta: "LIDER UNO", contexto: "Trabaja en: TABLERO DE SOLICITUDES.", ocupacion: null, creaHu: null, aMano: [], sinSaber: [] });
    expect(await loadProfile(dataDir)).toMatchObject({ azure: { project: "Nuevo" } });
    // Completo, no se vuelve a llamar a Azure.
    const calls = w.calls;
    await ensureProfile(dataDir, { fetchImpl });
    expect(w.calls).toBe(calls);
  });

  it("si lo último de su lista lo cambió otra persona, cuenta el proyecto donde ella trabajó", async () => {
    const { dataDir, fetchImpl } = await account(world({ items: [{ id: 1, project: "Viejo", changedBy: OTHER }, { id: 2, project: "Nuevo" }] }));
    expect((await ensureProfile(dataDir, { fetchImpl })).azure.project).toBe("Nuevo");
  });

  it("un líder sin Tasks propias queda con el proyecto de las HU que mueve", async () => {
    const { dataDir, fetchImpl } = await account(world({ items: [{ id: 7, type: "User Story", project: "Nuevo", title: "Tablero de cierre", mine: false }] }));
    expect(profileView(await ensureProfile(dataDir, { fetchImpl }))).toMatchObject({ proyecto: "Nuevo", etiqueta: null, contexto: "Trabaja en: Tablero de cierre." });
  });

  it("sin actividad no adivina: queda sin proyecto, se dice cómo ponerlo y se completa cuando la haya", async () => {
    const w = world({ items: [] });
    const { dataDir, fetchImpl } = await account(w);
    const p = await ensureProfile(dataDir, { fetchImpl });
    expect(profileView(p)).toMatchObject({ proyecto: null, nombre: ME.displayName, sinSaber: ["proyecto", "etiqueta", "contexto"] });
    expect(() => projectOf(p)).toThrow(/indica el proyecto/);
    w.items = world().items;
    // Se acaba de mirar: no se repite en cada comando, sí un rato después.
    expect((await ensureProfile(dataDir, { fetchImpl })).azure.project).toBeUndefined();
    expect((await ensureProfile(dataDir, { fetchImpl, nowMs: Date.now() + 11 * 60_000 })).azure.project).toBe("Nuevo");
  });

  it("solo un token que falta o que Azure rechaza lo impide, y el error dice eso", async () => {
    await expect(ensureProfile(await tempDir("linky-perfil-"))).rejects.toThrow(/azure connect/);
    const { dataDir, fetchImpl } = await account(world({ status: 401 }));
    await expect(ensureProfile(dataDir, { fetchImpl })).rejects.toThrow(/token|PAT|credencial/i);
    expect(await profileOrNull(dataDir, { fetchImpl })).toBeNull();
    expect(await loadProfile(dataDir)).toBeNull();
  });

  it("con proyecto, un Azure caído no detiene nada ni se vuelve a esperar en cada comando", async () => {
    const w = world({ items: [{ id: 1, project: "Nuevo" }] });
    const { dataDir, fetchImpl } = await account(w);
    expect((await ensureProfile(dataDir, { fetchImpl })).azure.project).toBe("Nuevo"); // sin etiqueta ni contexto
    w.down = true;
    const later = Date.now() + 25 * 3_600_000;
    expect((await ensureProfile(dataDir, { fetchImpl, nowMs: later })).azure.project).toBe("Nuevo");
    const calls = w.calls;
    expect((await ensureProfile(dataDir, { fetchImpl, nowMs: later + 1000 })).azure.project).toBe("Nuevo");
    expect(w.calls).toBe(calls);
  });
});

describe("lo que la persona pone a mano", () => {
  it("no se cambia, tampoco lo que dejó sin valor; lo demás sí se completa", async () => {
    const { dataDir, fetchImpl } = await account(world());
    await setProfile({ proyecto: "viejo", etiqueta: "" }, dataDir, { fetchImpl });
    const p = await ensureProfile(dataDir, { fetchImpl, force: true });
    expect(profileView(p)).toMatchObject({ proyecto: "Viejo", etiqueta: null, nombre: ME.displayName, aMano: expect.arrayContaining(["proyecto", "etiqueta"]) });
    expect(p.azure.defaultTags).toEqual([]);
  });

  it("al cambiar de proyecto, la etiqueta y el contexto deducidos se vuelven a leer del nuevo", async () => {
    const { dataDir, fetchImpl } = await account(world());
    await ensureProfile(dataDir, { fetchImpl });
    expect(profileView(await setProfile({ proyecto: "Viejo" }, dataDir, { fetchImpl }))).toMatchObject({ proyecto: "Viejo", etiqueta: "LIDER DOS", contexto: null });
    // Vaciarlo lo devuelve a lo que diga Azure.
    expect(profileView(await setProfile({ proyecto: "" }, dataDir, { fetchImpl }))).toMatchObject({ proyecto: "Nuevo", etiqueta: "LIDER UNO", aMano: [] });
  });

  it("un perfil guardado antes conserva todo; solo se le completa el proyecto si le faltaba", async () => {
    const { dataDir, fetchImpl } = await account(world());
    const old = createEmptyProfile({ azure: { organizationUrl: ORG, project: " ", defaultTags: [] }, workContext: { occupation: "Analista", projectContext: "Reportes del área" }, huCreation: "leader_or_third_party_only" });
    await saveProfile(old, dataDir);
    expect(profileView(await ensureProfile(dataDir, { fetchImpl }))).toMatchObject({ proyecto: "Nuevo", nombre: ME.displayName, etiqueta: null, ocupacion: "Analista", contexto: "Reportes del área", creaHu: false });
  });

  it("horario, ocupación y política de HU se guardan validados; lo que no existe se rechaza", async () => {
    const { dataDir, fetchImpl } = await account(world());
    const horario = { lunesAJueves: { start: "07:00", end: "16:30" }, viernes: { start: "07:00", end: "15:00" }, almuerzo: { start: "12:00", end: "13:00" } };
    expect(profileView(await setProfile({ horario, ocupacion: "Líder de datos", creaHu: true }, dataDir, { fetchImpl, terminal: true }))).toMatchObject({ horario: { ...horario, minutosDeAlmuerzo: 60 }, ocupacion: "Líder de datos", creaHu: true });
    await expect(setProfile({ horario: { ...horario, viernes: { start: "15:00", end: "07:00" } } }, dataDir, { fetchImpl })).rejects.toThrow(/horario\.viernes/);
    await expect(setProfile({ lider: "x" } as never, dataDir, { fetchImpl })).rejects.toThrow(/no conozco lider/);
    await expect(setProfile({ proyecto: "Inexistente" }, dataDir, { fetchImpl })).rejects.toThrow(/No hay un proyecto «Inexistente»/);
  });
});

describe("lo que no se cambia desde el perfil", () => {
  it("sin Azure conectado también se guarda: Ripor lo toma ya y el perfil apenas haya Azure; se puede cambiar solo una parte", async () => {
    const dataDir = await tempDir("linky-perfil-");
    await saveRiporProfile({ ...emptyRiporProfile(), setupComplete: true }, dataDir);
    const lunesAJueves = { start: "08:00", end: "17:30" };
    expect(profileView(await setProfile({ horario: { lunesAJueves } }, dataDir))).toMatchObject({ organizacion: null, horario: { lunesAJueves, viernes: { start: "08:00", end: "17:00" } } });
    expect((await loadRiporProfile(dataDir))!.schedule).toMatchObject({ monThuStart: "08:00", monThuEnd: "17:30", friStart: "08:00" });
    await setProfile({ ocupacion: "analista", horario: { viernes: { start: "07:00", end: "16:00" } } }, dataDir);
    expect(await loadProfile(dataDir)).toBeNull();
    expect((await pendingProfile(dataDir))!.schedule).toMatchObject({ mondayToThursday: lunesAJueves, friday: { start: "07:00", end: "16:00" } });

    await saveOrgPat(await resolveRiporSecretStore(), ORG, "x".repeat(52));
    await registerAzureOrg({ organizationUrl: ORG, auth: "pat" }, { primary: true, dataDir });
    const p = await ensureProfile(dataDir, { fetchImpl: azure({ [ORG]: world() }) });
    expect(profileView(p)).toMatchObject({ organizacion: ORG, proyecto: "Nuevo", ocupacion: "analista", horario: { lunesAJueves, viernes: { start: "07:00", end: "16:00" } } });
    expect(p.manual).toEqual(expect.arrayContaining(["horario", "ocupacion"]));
    expect(await pendingProfile(dataDir)).toBeNull();
  });

  it("el permiso de crear HU: fuera de la terminal se rechaza y no queda nada guardado, tampoco por la herramienta MCP", async () => {
    const { dataDir, fetchImpl } = await account(world());
    await ensureProfile(dataDir, { fetchImpl });
    await expect(setProfile({ creaHu: true, ocupacion: "Analista" }, dataDir, { fetchImpl })).rejects.toThrow(/hu-permission/);
    expect(await loadProfile(dataDir)).toMatchObject({ manual: [], workContext: {} });
    expect((await loadProfile(dataDir))?.huCreation).toBeUndefined();
    const tool = TOOLS.find((t) => t.name === "linky_profile")!;
    expect(JSON.stringify(tool)).not.toContain("creaHu");
    // La herramienta corre este mismo comando, sin terminal.
    const a = argvHelpers(["node", "linky", ...tool.toArgs({ set: { creaHu: true } })]);
    await expect(runProfile(a, dataDir)).rejects.toThrow(/hu-permission/);
  });

  it("quién es en Azure: el nombre que pone la persona es cómo se le habla, y la identidad sigue siendo la de su token", async () => {
    const { dataDir, fetchImpl } = await account(world());
    const p = await setProfile({ nombre: OTHER.displayName }, dataDir, { fetchImpl });
    expect(profileView(p)).toMatchObject({ nombre: OTHER.displayName, cuenta: ME.uniqueName });
    expect(p.azure.identity).toEqual({ id: expect.any(String), uniqueName: ME.uniqueName, displayName: ME.displayName });
    // Un perfil de antes, sin identidad, la toma del token aunque no le falte nada más.
    await saveProfile({ ...p, azure: { ...p.azure, identity: undefined }, deducedAt: undefined }, dataDir);
    expect((await ensureProfile(dataDir, { fetchImpl })).azure.identity?.uniqueName).toBe(ME.uniqueName);
  });
});

describe("al cambiar de organización principal", () => {
  it("cada una tiene su proyecto, y al volver se recupera el de antes", async () => {
    const { dataDir, fetchImpl } = await account(world(), { [OTRA]: world({ items: [{ id: 1, project: "Cliente" }] }) });
    await setProfile({ proyecto: "Viejo", ocupacion: "Analista" }, dataDir, { fetchImpl });
    await setPrimaryAzureOrg(OTRA, dataDir);
    expect(profileView(await ensureProfile(dataDir, { fetchImpl }))).toMatchObject({ organizacion: OTRA, proyecto: "Cliente", ocupacion: "Analista", aMano: ["ocupacion"] });
    await setPrimaryAzureOrg(ORG, dataDir);
    expect(profileView(await ensureProfile(dataDir, { fetchImpl }))).toMatchObject({ organizacion: ORG, proyecto: "Viejo", aMano: expect.arrayContaining(["proyecto", "ocupacion"]) });
  });
});

describe("doctor y recordatorio", () => {
  it("doctor arma el perfil y no pide configurar nada; con el token vencido solo lo dice su fila", async () => {
    const w = world();
    const { dataDir, fetchImpl } = await account(w);
    vi.stubGlobal("fetch", fetchImpl);
    const azureOf = async () => (await runDoctor({ dataDir, skipBrowser: true, only: ["azure"] })).checks;
    expect((await azureOf()).find((c) => c.area === "azure perfil")).toMatchObject({ ok: true, detail: "Nuevo" });
    const other = await account(world({ status: 401 }), {}, "z".repeat(52));
    vi.stubGlobal("fetch", other.fetchImpl);
    const checks = (await runDoctor({ dataDir: other.dataDir, skipBrowser: true, only: ["azure"] })).checks;
    expect(checks.map((c) => [c.area.split(" ")[1], c.fallo])).toEqual([[ORG, "vencida"]]);
  });

  it("el vencimiento sale de la organización principal, no de uno viejo guardado en el perfil", async () => {
    const p = { ...createEmptyProfile({ azure: { organizationUrl: ORG, defaultTags: [] }, workContext: {} }), patLifecycle: { dateSource: "user_reported" as const, expiresOn: "2020-01-01", deviceTimeZone: "America/Bogota", reminderDaysBefore: 7 as const } };
    expect(patReminderOf(p, { primary: ORG, orgs: [{ organizationUrl: ORG, auth: "pat", expiresOn: "2199-01-01" }] })).toMatchObject({ expiresOn: "2199-01-01", level: "ok" });
    expect(patReminderOf(p, { primary: ORG, orgs: [{ organizationUrl: ORG, auth: "pat" }] })).toBeNull();
    expect(patReminderOf(p, { orgs: [] })?.level).toBe("expired");
  });
});

describe("lo que se lee de Azure", () => {
  it("ofrece los proyectos y las etiquetas para elegir, sin repetir la HU de cada sprint", async () => {
    const items: Item[] = [
      ...["LIDER UNO; otra", "LIDER UNO"].map((tags, i) => ({ id: i + 1, project: "Datos", tags, parent: 10 })),
      { id: 3, project: "Datos", tags: "lider dos", parent: 11 },
      { id: 4, project: "Otro", tags: "X", parent: 12 },
      { id: 10, type: "User Story", project: "Datos", title: "HU_001_ID_242_TABLERO_DE_SOLICITUDES - S20" },
      { id: 11, type: "User Story", project: "Datos", title: "HU_002_ID_242_TABLERO DE SOLICITUDES - S21" },
    ];
    const read = (over: Partial<World>) => deduceFromAzure({ organizationUrl: ORG, auth: { pat: "x" }, fetchImpl: azure({ [ORG]: world(over) }) });
    const r = await read({ items, projects: [{ name: "Aparte" }, { name: "Datos" }, { name: "Otro" }] });
    expect(r).toMatchObject({ nombre: ME.displayName, identidad: ME, proyecto: "Datos", etiqueta: "LIDER UNO", contexto: "Trabaja en: TABLERO DE SOLICITUDES." });
    expect(r.proyectos.map((p) => p.nombre)).toEqual(["Datos", "Otro", "Aparte"]);
    expect(r.hus.map((h) => [h.id, h.tusTasks])).toEqual([[10, 2], [11, 1]]);
    // Sin actividad: el proyecto solo si es el único, con sus propias palabras.
    expect(await read({ items: [] })).not.toHaveProperty("proyecto");
    expect(await read({ items: [], projects: [{ name: "Datos", description: "Tableros y reportes del área para toda la empresa." }] })).toMatchObject({ proyecto: "Datos", contexto: "Tableros y reportes del área para toda la empresa." });
    // Una sola Task no dice cuál es su etiqueta de siempre.
    expect(await read({ items: items.slice(0, 1) })).not.toHaveProperty("etiqueta");
  });
});
