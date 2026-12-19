/**
 * El plan del área desde la interfaz: el líder vincula el Excel del plan, propone y guarda el formato y crea la pestaña de cada
 * persona; escribe sus «Reglas para la IA», que su equipo ve sin poder cambiarlas; la persona permite la vista previa de su pestaña
 * y no puede escribir en la de otra. El puente es el Puente.gs real con Drive simulado, Azure es el doble del CLI y el asistente es
 * uno de mentira que solo usa las herramientas. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas (sin fechas a la vista).
 */
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import type { Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { createFiles } from "../server/files/files.js";
import { workbookGrid } from "../server/documents/edit/index.js";
import type { Attachment, FileKind, UiMessage } from "../shared/protocol.js";
import { cleanup, runCleanup, toolResults } from "./e2e/day.js";
import { LINKY, startGoogleApps } from "./e2e/googleApps.js";
import { choose, freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { FAST, GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { closeTestStores } from "./stores.js";
import { PLAN_LINK, PLAN_XID, planBook } from "./plan-area-libro.js";

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const LIDER = "lider.plan@empresa.co", ANA = "responsable.demo@ejemplo.com", LUIS = "luis.plan@empresa.co";
const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(() => ui?.close(), 120_000);

/** Una parte de la pantalla, sin lo de alrededor. */
async function part(l: Locator, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  // Arriba del todo, debajo de la cabecera fija del panel; la captura es lo que se ve de esa parte.
  await l.evaluate((el) => {
    el.scrollIntoView({ block: "start" });
    let p = el.parentElement;
    while (p && p.scrollHeight <= p.clientHeight) p = p.parentElement;
    p?.scrollBy(0, -140);
  });
  await l.page().waitForTimeout(400);
  const box = (await l.boundingBox())!;
  const view = l.page().viewportSize()!;
  const y = Math.max(0, box.y), bottom = Math.min(view.height, box.y + box.height);
  await l.page().screenshot({ path: path.join(SHOTS, `${name}.png`), clip: { x: Math.max(0, box.x - 8), y: Math.max(0, y - 8), width: Math.min(view.width, box.width + 16), height: bottom - y + 16 } });
}

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (r: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: r, raw: r }, usage });
const text = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }];
const call = (toolName: string, input: unknown, intro: string) => [...text(intro), { type: "tool-call", toolCallId: `x${randomUUID().slice(0, 8)}`, toolName, input: JSON.stringify(input) }, finish("tool-calls")];

/** Un asistente de mentira: intenta escribir en la pestaña de Luis y cuenta lo que respondió Linky. */
function scripted(): Ai {
  const steps = (prompt: Array<{ role: string; content: unknown }>) => {
    const tried = toolResults(prompt).find((x) => x.name === "hoja_preparar");
    if (!tried) return call("hoja_preparar", { hoja: "Plan de trabajo del área", pestana: "Luis", cambios: [{ celda: "L4", valor: 2 }] }, "Intento marcar la semana en la pestaña de Luis. ");
    return [...text(`No se pudo: ${tried.text.replace(/^Error:\s*/, "")} Tu Linky solo escribe en tu pestaña; las de los demás son de cada persona y de tu líder.`), finish("stop")];
  };
  const model = new MockLanguageModelV4({
    doGenerate: revisor() as never,
    doStream: async (o: { prompt: unknown }) => ({ stream: new ReadableStream({ start: (c) => (steps(o.prompt as never).forEach((p) => c.enqueue(p)), c.close()) }) }) as never,
  });
  return { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
}

describe("plan del área en la interfaz", () => {
  it("el líder configura el formato y crea las pestañas; escribe las reglas para la IA; la persona ve su pestaña al día y no toca la de otra", async (ctx) => {
    if (!ui) return ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY, origins: new Set([origin, ORIGIN]) }, FAST, true, { staticDir: ui!.dist, ai: scripted(), workspaces: mock, puente: { waitMs: 30_000, lapsPerMinute: 100_000, clock: () => Date.parse("2026-12-16T10:00:00-05:00") } });
    const g = await startGoogleApps(() => a.app);
    cleanup.push(g.close);
    await g.file({ id: PLAN_XID, title: "Plan de trabajo del área.xlsx", excel: true, xlsx: planBook().toString("base64") });
    const admin = await bootstrapAdmin(a);
    expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
    const { browser: lider, user: jefe } = await addMember(a, admin, LIDER, "Laura Ríos", "203.0.113.31", { role: "lider" });
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.32", { leaderId: jefe.id });
    const { browser: luis, user: luisUser } = await addMember(a, admin, LUIS, "Luis Gómez", "203.0.113.33", { leaderId: jefe.id });
    for (const [p, email, id] of [[lider, LIDER, jefe.id], [ana, ANA, user.id], [luis, LUIS, luisUser.id]] as const) {
      await a.store.updateUser(id, { onboarded: true });
      expect(await g.open(email, String((await p.req("POST", "/api/connectors/google/puente/start")).body.url))).toMatch(/^Listo/);
    }
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    let on = true;
    const minutes = (async () => {
      while (on) {
        for (const email of [LIDER, ANA, LUIS]) await g.tick(email);
        await new Promise((r) => setTimeout(r, 150));
      }
    })();
    cleanup.push(async () => {
      on = false;
      await minutes;
    });

    const enter = async (email: string): Promise<Page> => {
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(90_000);
      await page.goto(origin);
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      return page;
    };
    const google = async (page: Page) => {
      await page.getByRole("button", { name: "Conectores" }).first().click();
      const card = page.locator(".conn", { has: page.locator(".conn__name", { hasText: /^Google$/ }) });
      await card.locator(".pill", { hasText: "Conectado" }).waitFor();
      if (!/is-open/.test((await card.getAttribute("class")) ?? "")) await card.locator(".conn__head").click();
      return card;
    };

    // ---- el líder vincula el plan, propone el formato desde la modelo y lo guarda (sin fechas de inicio y fin)
    const lead = await enter(LIDER);
    await google(lead);
    await lead.getByLabel("Enlace de la hoja").fill(PLAN_LINK);
    await lead.getByLabel("Enlace de la hoja").press("Enter");
    await lead.getByText("«Plan de trabajo del área.xlsx» vinculada.").waitFor();
    await lead.getByRole("button", { name: "Plan del área" }).click();
    const panel = lead.locator(".plan-panel");
    await panel.getByRole("button", { name: "Proponer formato" }).click();
    const columns = panel.locator("fieldset", { hasText: "Qué columna es qué" });
    await columns.getByText("E · Observación").first().waitFor();
    for (const label of ["Fecha de inicio", "Fecha de fin"]) await choose(columns.getByLabel(label), "No está");
    await part(columns, "1-lider-formato-del-plan");
    await panel.getByRole("button", { name: "Guardar formato" }).click();
    const create = panel.getByRole("form", { name: "Crear la pestaña de una persona" });
    for (const [who, tab] of [["Ana Pérez", "Ana"], ["Luis Gómez", "Luis"]]) {
      await choose(create.getByLabel("Persona"), who);
      await create.getByLabel("Nombre de la pestaña").fill(tab);
      await create.getByRole("button", { name: "Crear pestaña" }).click();
      await panel.getByRole("list", { name: "Pestañas del plan" }).getByText(`Pestaña «${tab}»`).waitFor();
    }
    await part(panel, "2-lider-pestanas-por-persona");
    const book = await workbookGrid("p.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    expect(book.map((s) => s.name)).toEqual(["Modelo", "Ana", "Luis"]);

    // ---- el líder escribe sus reglas para la IA en «Atender solicitudes de mi equipo»
    await lead.keyboard.press("Escape");
    await lead.getByRole("button", { name: "Automatizaciones" }).first().click();
    await lead.getByRole("button", { name: "Nueva automatización" }).click();
    await lead.getByRole("radio", { name: /Llega una solicitud/ }).click();
    await lead.getByLabel("Tus criterios para una HU").fill("Qué se necesita, para quién y cómo se sabrá que quedó listo.");
    const rules = lead.getByRole("region", { name: "Reglas para la IA" }).or(lead.locator("section.ai-rules")).first();
    await rules.getByLabel("Qué sabe").fill("Área de datos: tableros y consultas para servicio al cliente. Las HU van en el proyecto del área.");
    await rules.getByLabel("Título de la HU").fill("HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>: que diga qué se desarrolla");
    await rules.getByLabel("CECO").fill("242");
    await rules.getByLabel("Título de cada Task").fill("Lo que se entrega ese día, en pocas palabras");
    await rules.getByLabel("Filas de la hoja del plan").fill("Una fila por Task bajo el Hito de su HU");
    await part(rules, "3-lider-reglas-para-la-ia");
    await lead.getByRole("button", { name: "Guardar", exact: true }).click();
    await lead.getByRole("button", { name: "Guardado" }).waitFor();
    await lead.locator(".flow-top .crumb").click();
    await lead.getByRole("region", { name: "Tus automatizaciones" }).or(lead.locator("section.auto-list")).first().getByText("Atender solicitudes de mi equipo").first().waitFor();

    // ---- Ana ve las reglas de su líder, sin poder cambiarlas
    const page = await enter(ANA);
    await page.getByRole("button", { name: "Mensajes" }).first().click();
    await page.getByRole("button", { name: /Laura Ríos/ }).first().click();
    const theirs = page.locator("details.talk__rules");
    await theirs.locator("summary").click();
    await theirs.getByText("242").first().waitFor();
    expect(await theirs.locator("input, textarea").count()).toBe(0);
    await part(theirs, "4-equipo-ve-las-reglas-de-su-lider");
    await page.keyboard.press("Escape");

    // ---- Ana: su pestaña en Conectores, sin crear, renombrar ni borrar pestañas
    await google(page);
    const mine = page.locator(".plan-mine");
    await mine.waitFor();
    await mine.getByText(/Tu pestaña del plan: «Ana»/).waitFor();
    expect(await page.getByRole("button", { name: "Plan del área" }).count()).toBe(0);
    expect(await page.getByRole("button", { name: /Borrar la pestaña|Renombrar la pestaña|Crear pestaña/ }).count()).toBe(0);
    await part(page.locator(".sheets"), "5-usuario-su-pestana-sin-crear-ni-borrar");
    await page.keyboard.press("Escape");

    // ---- su automatización del plan: la vista previa espera su permiso y, al permitirla, la pestaña queda al día
    const auto = (await ana.req("POST", "/api/automations", { nombre: "Mantener mi pestaña del plan", cuando: { tipo: "cambio", objeto: "task", persona: "yo" }, hacer: { tipo: "plan" } })).body;
    expect(auto.id, JSON.stringify(auto)).toBeTruthy();
    await page.getByRole("button", { name: "Automatizaciones" }).first().click();
    await page.getByRole("button", { name: "Ejecutar ahora" }).first().click();
    const waiting = page.getByRole("region", { name: "Esperan tu permiso" }).or(page.locator("section.auto-waiting")).first();
    await waiting.getByText(/Fila nueva después de la 5/).first().waitFor();
    await part(waiting, "6-usuario-vista-previa-de-su-pestana");
    await waiting.getByRole("button", { name: "Permitir", exact: true }).first().click();
    let after = await workbookGrid("q.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    for (let i = 0; i < 120 && !after.find((s) => s.name === "Ana")!.cells["6:5"]; i++) {
      await page.waitForTimeout(500);
      after = await workbookGrid("q.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    }
    const hers = after.find((s) => s.name === "Ana")!;
    expect([hers.cells["4:5"]?.v, hers.cells["4:12"]?.v, hers.cells["6:5"]?.v, hers.cells["6:12"]?.v]).toEqual(["- Tarea: 4101. Diseñar modelo de datos del tablero - Datos", 2, "- Tarea: 4103. Publicar tablero en el espacio del equipo - Datos", 1]);
    expect(after.find((s) => s.name === "Luis")!.cells).toEqual(after.find((s) => s.name === "Modelo")!.cells);
    await page.keyboard.press("Escape");

    // ---- el archivo como quedó en Drive, en el visor, en la pestaña de Ana
    const files = createFiles(a.t.dir, a.t.keys, a.store);
    const saved = await files.save(user.id, "Plan de trabajo del área.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    const chat = await a.store.createConversation(user.id, "Mi pestaña del plan en Drive");
    await a.store.linkFiles(user.id, chat, [saved.id]);
    const att: Attachment = { id: saved.id, name: saved.name, mediaType: saved.mediaType, kind: saved.kind as FileKind, size: saved.size };
    const transcript: UiMessage[] = [{ id: randomUUID(), role: "user", createdAt: Date.now(), text: "Así quedó mi pestaña del plan.", attachments: [att] }];
    await a.store.saveConversation(user.id, chat, { transcript, history: { messages: [], previews: {} } });
    await page.reload();
    await page.getByRole("button", { name: /Mi pestaña del plan en Drive/ }).first().click();
    await page.locator(".msg--user .att", { hasText: "Plan de trabajo del área.xlsx" }).click();
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    await viewer.getByRole("tab", { name: "Ana" }).or(viewer.getByRole("button", { name: "Ana", exact: true })).first().click();
    await viewer.getByRole("cell", { name: "- Tarea: 4103. Publicar tablero en el espacio del equipo - Datos", exact: true }).waitFor();
    await shot(page, "7-usuario-pestana-al-dia-en-drive");
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "hidden" });

    // ---- y si le pide al chat escribir en la pestaña de Luis, no se puede
    await page.getByRole("button", { name: "Nueva conversación" }).first().click();
    await page.getByRole("textbox", { name: "Mensaje" }).fill("Marca 2 en la semana S3 de la pestaña de Luis");
    await page.getByRole("button", { name: "Enviar" }).click();
    await page.getByText(/No se pudo/).first().waitFor();
    await shot(page, "8-usuario-bloqueo-en-otra-pestana");
    expect((await workbookGrid("r.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"))).find((s) => s.name === "Luis")!.cells).toEqual(after.find((s) => s.name === "Luis")!.cells);
  }, 400_000);
});
