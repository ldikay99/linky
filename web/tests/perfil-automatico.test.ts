/**
 * El perfil se arma solo: al conectar Azure (proyecto, etiqueta, contexto) y Ripor (su último día reportado), y en una
 * cuenta que nunca lo tuvo, en el momento en que algo lo necesita. Lo que la persona puso a mano no se toca. Servidor y CLI
 * reales contra un Azure en memoria y un Ripor simulado; el asistente que atiende solicitudes es simulado.
 */
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { DEMO_OTHER, DEMO_PROJECT, createFakeAzure } from "../../agent/lib/azure/fakeHttp.js";
import { loadProfile, saveProfile } from "../../agent/lib/profile/store.js";
import { loadRiporProfile } from "../../agent/lib/ripor/profileStore.js";
import type { AzureProfile, RiporDefaults } from "../shared/protocol.js";
import type { Automation, AutomationRun, AutomationsView } from "../shared/work.js";
import { cli } from "../server/linky/workspace.js";
import type { registerRoutes } from "../server/routes.js";
import { azureWork } from "../server/work/azureWork.js";
import type { AgentInput } from "../server/work/requestAgent.js";
import { agente, hu } from "./agente.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { ME, ORG, RIPOR_AREA, RIPOR_AUTH_COOKIE, RIPOR_TRANSPORT, riporCookieValue, riporRawReport, startFakeRipor } from "./e2e/fakes.js";
import { addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { revisor } from "./revisor.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

/** Azure en memoria por HTTP con un solo token bueno. La persona trabajó hace poco en Proyecto Demo y hace meses en el otro. */
async function startAzure(pat: string) {
  const fake = createFakeAzure({ org: ORG, iterations: [{ name: "Sprint 21", start: ago(5).slice(0, 10), finish: ago(-9).slice(0, 10) }] });
  fake.items.clear();
  const me = { displayName: ME.displayName, uniqueName: ME.mail };
  const item = (id: number, type: string, project: string, title: string, days: number, extra: Record<string, unknown> = {}) =>
    fake.items.set(id, {
      id,
      rev: 1,
      relations: [],
      fields: { "System.WorkItemType": type, "System.TeamProject": project, "System.IterationPath": project, "System.AreaPath": project, "System.Title": title, "System.State": "En Curso", "System.AssignedTo": me, "System.CreatedBy": me, "System.ChangedBy": me, "System.ChangedDate": ago(days), "System.Tags": "LAURA RIOS", ...extra },
    });
  item(1, "User Story", DEMO_PROJECT, "Tablero de solicitudes por canal", 1);
  item(2, "Task", DEMO_PROJECT, "Consulta por canal", 1, { "System.Parent": 1 });
  item(3, "Task", DEMO_PROJECT, "Validar totales", 2, { "System.Parent": 1 });
  for (const id of [11, 12, 13, 14]) item(id, "Task", DEMO_OTHER, `Trabajo anterior ${id}`, 120 + id, { "System.Tags": "OTRO LIDER" });
  const auth = `Basic ${Buffer.from(`:${pat}`).toString("base64")}`;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url!, "https://dev.azure.com");
    const p = decodeURIComponent(url.pathname);
    const json = (v: unknown, status = 200) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    if (req.headers.authorization !== auth) return json({ message: "TF400813: no autorizado" }, 401);
    if (p.endsWith("/_apis/connectionData")) return json({ authenticatedUser: { id: ME.id, providerDisplayName: ME.displayName, properties: { Account: { $value: ME.mail } } } });
    if (p.endsWith("/_apis/identities")) return json({ value: [] });
    if (p.endsWith("/_apis/projects")) return json({ value: [{ name: DEMO_OTHER }, { name: DEMO_PROJECT }] });
    const r = await fake.fetch(url, { method: req.method, ...(body ? { body: body.replaceAll("@Me", `'${ME.mail}'`) } : {}) });
    res.writeHead(r.status, { "content-type": "application/json" }).end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))));
  return { fake, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe.each(BACKENDS)("perfil automático (%s)", (backend) => {
  async function area() {
    const pat = `e2e${randomBytes(36).toString("base64url")}`;
    const cookie = riporCookieValue(randomBytes(8).toString("hex"));
    const azure = await startAzure(pat);
    const ripor = await startFakeRipor({ cookie });
    cleanup.push(() => ripor.close());
    const net = { LINKY_TEST_NET_MAP: JSON.stringify({ "https://dev.azure.com": azure.url, "https://vssps.dev.azure.com": azure.url, "https://ripor.co": ripor.url }), NODE_OPTIONS: `--import=${GUARD}` };
    const seen: AgentInput[] = [];
    let work!: ReturnType<typeof registerRoutes>["work"];
    const a = await makeApp(backend, "multi", {}, undefined, false, {
      workspaces: (base) => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, ...net } }) }),
      ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model: new MockLanguageModelV4({ doGenerate: revisor() }), transcriber: null, embedder: null, problem: null },
      workOptions: { agente: agente([hu()], seen) },
      onRoutes: (r) => (work = r.work),
    });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const { browser: me, user } = await addMember(a, admin, ME.mail, ME.displayName, undefined, { role: "lider" });
    const ws = a.workspaces.forUser((await a.store.userById(user.id))!);
    const connect = async (token = pat) => {
      const r = await me.req("POST", "/api/connectors/azure", { organizationUrl: ORG, pat: token, primary: true });
      expect(r.status, r.raw).toBe(200);
      await a.connectors.settled();
    };
    /** Una cuenta de antes: Azure conectado y sin perfil. */
    const forget = () => rm(path.join(ws.linkyDir, "profile.json"), { force: true });
    return { a, admin, me, user, ws, azure, ripor, cookie, pat, seen, work, connect, forget };
  }

  it("al conectar Azure queda armado con el proyecto donde trabajó más hace poco, y conectar no lo espera", async () => {
    const { me, ws, connect } = await area();
    expect((await me.session()).body).not.toHaveProperty("onboarded");
    await connect();
    expect(await loadProfile(ws.linkyDir)).toMatchObject({ azure: { project: DEMO_PROJECT, identity: { id: ME.id, uniqueName: ME.mail } }, responsibility: { responsibleTag: "LAURA RIOS", assignedDisplayName: ME.displayName }, manual: [] });
    const card = (await me.req("GET", "/api/connectors/azure")).body;
    expect(card).toMatchObject({ state: "connected", hasOrg: true });
    const seen = (await me.req("GET", "/api/connectors/azure/profile")).body as unknown as AzureProfile;
    expect(seen).toMatchObject({ project: DEMO_PROJECT, tag: "LAURA RIOS", occupation: "" });
    expect(seen.projects.map((p) => p.name).sort()).toEqual([DEMO_OTHER, DEMO_PROJECT].sort());
    expect((await me.req("POST", "/api/onboarding/complete")).status).toBe(404);
  }, 180_000);

  it("lo que la persona corrige se queda: ni volver a conectar ni volver a leer Azure lo cambian", async () => {
    const { me, ws, connect } = await area();
    await connect();
    const saved = await me.req("PUT", "/api/connectors/azure/profile", { project: DEMO_OTHER, tag: "MI LIDER" });
    expect(saved.status, saved.raw).toBe(200);
    expect(saved.body).toMatchObject({ project: DEMO_OTHER, tag: "MI LIDER" });
    await connect();
    await me.req("GET", "/api/connectors/azure/profile");
    expect(await loadProfile(ws.linkyDir)).toMatchObject({ azure: { project: DEMO_OTHER }, responsibility: { responsibleTag: "MI LIDER" } });
    expect((await me.req("PUT", "/api/connectors/azure/profile", {})).status).toBe(400);
  }, 180_000);

  it("la cuenta de Azure de la persona es la de su token: ni su nombre ni el permiso de crear HU se cambian por el perfil", async () => {
    const { a, user, ws, connect } = await area();
    await connect();
    expect((await cli(ws, ["profile", '--set={"nombre":"Ana Pérez"}'])).ok).toBe(true);
    expect((await loadProfile(ws.linkyDir))?.responsibility.assignedDisplayName).toBe("Ana Pérez");
    const account = async () => azureWork(a.store, a.workspaces.forUser).ownAccount((await a.store.userById(user.id))!);
    expect(await account()).toEqual([ME.mail, ME.displayName]);
    // Un perfil de antes, sin la identidad: se lee del token en ese momento.
    const p = (await loadProfile(ws.linkyDir))!;
    await saveProfile({ ...p, azure: { ...p.azure, identity: undefined }, deducedAt: undefined }, ws.linkyDir);
    expect(await account()).toEqual([ME.mail, ME.displayName]);
    const hu = await cli(ws, ["profile", '--set={"creaHu":true}']);
    expect([hu.ok, hu.text]).toEqual([false, expect.stringMatching(/hu-permission/)]);
    expect((await loadProfile(ws.linkyDir))?.huCreation).toBeUndefined();
  }, 180_000);

  it("Ripor toma el proyecto, la tarea y el transporte del último día reportado, y sin un día reportado se eligen en su tarjeta", async () => {
    const { a, me, ws, ripor, cookie } = await area();
    const login = () => me.req("POST", "/api/connectors/ripor/session", { session: `cookie: ${RIPOR_AUTH_COOKIE}=${cookie}` });
    expect((await login()).status).toBe(200);
    await a.connectors.settled();
    expect((await me.req("GET", "/api/connectors/ripor?force=1")).body).toMatchObject({ state: "attention", label: "Elige tu proyecto", riporSession: true });
    ripor.reports.push(riporRawReport(1, ago(3).slice(0, 10), 8.5, "Avance del tablero", `${ORG}/x`, RIPOR_TRANSPORT.formValue));
    expect((await login()).status).toBe(200);
    await a.connectors.settled();
    expect(await loadRiporProfile(ws.linkyDir)).toMatchObject({ setupComplete: true, areaProject: { label: RIPOR_AREA.label }, defaultTransport: { label: RIPOR_TRANSPORT.label } });
    expect((await me.req("GET", "/api/connectors/ripor?force=1")).body).toMatchObject({ state: "connected" });
    const now = (await me.req("GET", "/api/connectors/ripor/setup")).body as unknown as RiporDefaults;
    expect(now).toMatchObject({ project: RIPOR_AREA.label, transport: RIPOR_TRANSPORT.label });
    const other = now.transports.find((t) => t !== now.transport)!;
    expect((await me.req("POST", "/api/connectors/ripor/setup", { project: now.project, task: now.task, transport: other })).status).toBe(200);
    // Volver a iniciar sesión no deshace lo que eligió.
    expect((await login()).status).toBe(200);
    await a.connectors.settled();
    expect((await loadRiporProfile(ws.linkyDir))?.defaultTransport?.label).toBe(other);
  }, 240_000);

  it("una cuenta con Azure conectado y sin perfil se arregla sola con el primer comando que lo necesita", async () => {
    const { ws, connect, forget } = await area();
    await connect();
    await forget();
    const board = await cli(ws, ["azure", "board"]);
    expect(board.ok, board.text).toBe(true);
    expect(board.json).toMatchObject({ proyecto: DEMO_PROJECT });
    expect(await loadProfile(ws.linkyDir)).toMatchObject({ azure: { project: DEMO_PROJECT } });
  }, 180_000);

  it("líder sin perfil: su automatización no advierte nada y atiende la solicitud", async () => {
    const { a, admin, me, user, ws, seen, work, connect, forget } = await area();
    await connect();
    await forget();
    const ana = await addMember(a, admin, "ana@ejemplo.com", "Ana Pérez", "203.0.113.42", { leaderId: user.id });
    const made = await me.req("POST", "/api/automations", { nombre: "HU del equipo", cuando: { tipo: "solicitud" }, hacer: { tipo: "solicitud", modo: "crear", criterios: "Qué se necesita y para quién." } });
    expect(made.status, made.raw).toBe(200);
    expect((made.body as unknown as Automation).falta).toBeUndefined();
    await forget();
    expect((await ana.browser.req("POST", `/api/people/${user.id}/messages`, { texto: "Necesito una HU para el reporte de tiempos.", solicitud: true })).status).toBe(200);
    await work.automations.idle();
    expect(seen).toHaveLength(1);
    const [run] = JSON.parse((await me.req("GET", `/api/automations/${(made.body as unknown as Automation).id}/runs`)).raw) as AutomationRun[];
    expect(run, JSON.stringify(run)).toMatchObject({ estado: "espera" });
    expect(await loadProfile(ws.linkyDir)).toMatchObject({ azure: { project: DEMO_PROJECT } });
    expect(((await me.req("GET", "/api/automations")).body as unknown as AutomationsView).automatizaciones[0].falta).toBeUndefined();
  }, 240_000);
});
