/**
 * Panel de Azure y solicitudes al líder. El CLI corre de verdad contra el doble de Azure (LINKY_AZURE_MODE=mock): qué ve y
 * qué puede cada rol lo decide el núcleo con el alcance que le pasa la web.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { askReason } from "../server/linky/permissions.js";
import { LABELS, approvalCard, buildToolSet, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import { createRequests } from "../server/linky/requests.js";
import type { AzureApplied, AzureBoard, AzureProposal, LeaderRequests } from "../shared/protocol.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });

describe.each(BACKENDS)("panel de Azure en %s", (backend) => {
  async function area() {
    const a = await makeApp(backend, "multi", {}, FAST, false, { workspaces: mock });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "davis@empresa.co", "Davis Díaz", "203.0.113.31", { role: "lider" });
    const ana = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.32", { leaderId: lider.user.id });
    const luis = await addMember(a, admin, "luis@empresa.co", "Luis Gómez", "203.0.113.33");
    return { a, admin, lider, ana, luis };
  }

  it("una solicitud llega a su líder, que la resuelve una sola vez; nadie más la ve", async () => {
    const { a, admin, lider, ana, luis } = await area();
    const sent = await ana.browser.req("POST", "/api/requests", { texto: "Crear una HU para el tablero.", items: [4100] });
    expect(sent.body).toMatchObject({ lider: "Davis Díaz" });
    const inbox = (await lider.browser.req("GET", "/api/requests")).body as unknown as LeaderRequests;
    expect(inbox.recibidas).toMatchObject([{ persona: "Ana Pérez", texto: "Crear una HU para el tablero.", items: [4100], estado: "pendiente" }]);
    expect((await luis.browser.req("GET", "/api/requests")).body).toMatchObject({ recibidas: [], enviadas: [] });
    const id = inbox.recibidas[0].id;
    // Ni otra persona ni quien la envió pueden darla por hecha.
    for (const b of [luis.browser, ana.browser, admin]) expect((await b.req("POST", `/api/requests/${id}`, { estado: "hecha" })).status).toBeGreaterThanOrEqual(400);
    expect((await lider.browser.req("POST", `/api/requests/${id}`, { estado: "hecha", respuesta: "Es la #4200." })).status).toBe(200);
    expect((await lider.browser.req("POST", `/api/requests/${id}`, { estado: "rechazada" })).status).toBeGreaterThanOrEqual(400);
    expect((await ana.browser.req("GET", "/api/requests")).body).toMatchObject({ enviadas: [{ persona: "Davis Díaz", estado: "hecha", respuesta: "Es la #4200." }], lider: "Davis Díaz" });
    // Sin haber elegido líder: va al único que hay; con varios se le pregunta a cuál, y con el que nombra, le llega.
    expect((await luis.browser.req("POST", "/api/requests", { texto: "Cerrar la Task." })).body).toMatchObject({ lider: "Davis Díaz" });
    await addMember(a, admin, "julia@empresa.co", "Julia Gil", "203.0.113.39", { role: "lider" });
    await a.store.deleteUserData(luis.user.id);
    const ask = await luis.browser.req("POST", "/api/requests", { texto: "Cerrar la Task." });
    expect(ask.status).toBe(409);
    expect(JSON.stringify(ask.body)).toMatch(/¿A quién se la envío\? .*Davis Díaz/);
    expect((await luis.browser.req("POST", "/api/requests", { texto: "Cerrar la Task.", para: "administración del área" })).body).toMatchObject({ lider: "Administración del área" });
    expect((await admin.req("GET", "/api/requests")).body).toMatchObject({ lider: null, recibidas: [{ persona: "Luis Gómez" }] });
    // Al borrar sus datos, sus solicitudes se van.
    await a.store.deleteUserData(luis.user.id);
    expect((await admin.req("GET", "/api/requests")).body).toMatchObject({ recibidas: [] });
  });

  it("el tablero y los cambios: se aplica solo la propuesta propia y una sola vez", async () => {
    const { lider, ana } = await area();
    const board = (await lider.browser.req("GET", "/api/azure/board?sprint=Sprint%2012")).body as unknown as AzureBoard;
    expect(board.sprint?.name).toBe("Sprint 12");
    expect(board.hus.flatMap((h) => h.tasks).length).toBe(3);
    expect((await ana.browser.req("POST", "/api/azure/changes", { acciones: [{ accion: "crear_sprint" }] })).body).toMatchObject({ cambios: [], bloqueos: [expect.stringMatching(/tu líder/)] });
    const p = (await lider.browser.req("POST", "/api/azure/changes", { acciones: [{ accion: "cambiar", ids: [4102], estado: "cerrado" }] })).body as unknown as AzureProposal;
    expect(p.bloqueos).toEqual([]);
    expect(p.cambios[0]).toContain("En Curso → Cerrado");
    expect((await ana.browser.req("POST", "/api/azure/changes/apply", { snapshot: p.snapshot })).status).toBe(409);
    const done = (await lider.browser.req("POST", "/api/azure/changes/apply", { snapshot: p.snapshot })).body as unknown as AzureApplied;
    expect(done).toMatchObject({ ok: true, resultados: [{ id: 4102, ok: true }] });
    expect((await lider.browser.req("POST", "/api/azure/changes/apply", { snapshot: p.snapshot })).status).toBe(409);
  }, 60_000);

  it("en el chat: cada permiso aplica su propia propuesta, y las solicitudes van por herramienta", async () => {
    const { a, lider, ana } = await area();
    const requests = createRequests(a.store, "multi");
    const ctxOf = async (id: string): Promise<ToolContext> => {
      const user = (await a.store.userById(id))!;
      return { user, requests, conversationId: "c", ws: a.workspaces.forUser(user), files: {} as never, memory: {} as never, history: { messages: [], previews: {} } };
    };
    const [mine, boss] = [await ctxOf(ana.user.id), await ctxOf(lider.user.id)];
    expect((await runTool("lider_pedir", { texto: "Cierra la 4102.", items: [4102] }, mine)).text).toContain("Davis Díaz");
    const got = JSON.parse((await runTool("solicitudes", {}, boss)).text) as LeaderRequests;
    const preview = await runTool("azure_manage_preview", { actions: [{ accion: "cambiar", ids: [4102], estado: "cerrado" }] }, boss);
    expect(preview.ok).toBe(true);
    const snapshot = (JSON.parse(preview.text) as { snapshotHash: string }).snapshotHash;
    await runTool("azure_manage_preview", { actions: [{ accion: "cambiar", ids: [4103], etiquetas: ["Otra"] }] }, boss);
    const card = approvalCard("azure_manage_apply", boss.history, { snapshot });
    expect(card.summary.join()).toContain("#4102");
    expect(await askReason("normal", "azure_manage_apply", boss.history, card.backing)).toMatch(/Cerrado/);
    expect((await runApproved("azure_manage_apply", { snapshot, shownPreview: card.shown }, boss)).ok).toBe(true);
    expect((await runTool("solicitud_responder", { id: got.recibidas[0].id, estado: "hecha" }, boss)).ok).toBe(true);
    const admin = { ...boss, user: { ...boss.user, role: "admin" as const } };
    expect(buildToolSet(admin).lider_pedir).toBeDefined(); // cualquier rol le pide a un líder
    expect(buildToolSet(mine).lider_pedir).toBeDefined();
    expect(buildToolSet({ ...mine, requests: undefined }).solicitudes).toBeUndefined();
  }, 60_000);
});

it("permisos de los cambios: lo suelto y de rutina pasa; lotes, HU, sprints y cierres preguntan; borrar, siempre", async () => {
  const file = path.join(await mkdtemp(path.join(tmpdir(), "linky-manage-")), "p.json");
  const why = async (steps: unknown[], mode: "normal" | "total" = "normal", assigned = false) => {
    await writeFile(file, JSON.stringify({ steps, avisos: [] }));
    return askReason(mode, "azure_manage_apply", { messages: [], previews: {} }, { file, assigned });
  };
  const move = { kind: "update", fields: { "System.IterationPath": "P\\S" } };
  expect(await why([move])).toBeNull();
  expect(await why([{ kind: "create", type: "Task", fields: {} }])).toBeNull();
  expect(await why([{ kind: "create", type: "Task", fields: {} }], "normal", true)).toMatch(/otra persona/);
  expect(await why([move, move])).toMatch(/2 cambios/);
  expect(await why([{ kind: "create", type: "User Story", fields: {} }])).toMatch(/HU/);
  expect(await why([{ kind: "update", fields: { "System.AssignedTo": "x" } }])).toMatch(/rutina/);
  expect(await why([{ kind: "sprint_create" }])).toMatch(/sprints/);
  expect(await why([{ kind: "sprint_create" }, move], "total")).toBeNull();
  expect(await why([{ kind: "sprint_delete" }], "total")).toMatch(/borrado/);
  expect(await askReason("normal", "azure_manage_apply", { messages: [], previews: {} }, {})).toMatch(/revisar/);
  for (const n of ["azure_find", "azure_item", "azure_board", "azure_code", "azure_manage_preview", "azure_manage_apply"]) expect(LABELS[n]).toBeTruthy();
});
