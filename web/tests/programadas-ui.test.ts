/**
 * Tareas programadas y documentos como evidencia, desde la interfaz compilada en un Chrome o Edge sin ventana, con el
 * servidor real, Azure simulado (LINKY_AZURE_MODE=mock) y un modelo simulado: nada llama a un servicio real. Lo que
 * espera permiso se ve en el panel con su historial y se permite desde el chat con la tarjeta; un PDF y un Word van a una
 * Task con su ícono en la tarjeta y se abren en el visor antes de permitir. Sin Chrome ni Edge se salta. Con
 * LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { MockLanguageModelV4 } from "ai/test";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import type { registerRoutes } from "../server/routes.js";
import { automationSchema } from "../shared/work.js";
import * as fx from "./archivos-fixtures.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

let ui: Ui | null = null;
let prevMode: string | undefined;

beforeAll(async () => {
  prevMode = process.env.LINKY_AZURE_MODE;
  process.env.LINKY_AZURE_MODE = "mock";
  ui = await openUi();
}, 300_000);

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});

afterAll(async () => {
  await ui?.close();
  if (prevMode === undefined) delete process.env.LINKY_AZURE_MODE;
  else process.env.LINKY_AZURE_MODE = prevMode;
}, 120_000);

type Work = ReturnType<typeof registerRoutes>["work"];
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const calls = (...c: Array<[string, string, unknown]>) => [...c.map(([id, toolName, input]) => ({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) })), finish("tool-calls")];
const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];
const hashes = (seen: string) => [...seen.matchAll(/snapshotHash\\*":\s*\\*"([0-9a-f]{64})/g)].map((m) => m[1]);
const attachments = (seen: string) => [...seen.matchAll(/Adjunto id=([0-9a-f-]{36}) nombre=\\"([^"\\]+)\\"/g)].map((m) => ({ id: m[1], name: m[2] }));
const runIn = (seen: string) => /ejecucion\\*":\s*\\*"([0-9a-f-]{36})/.exec(seen)?.[1];
const weekly = (dias: number[], hora: string) => ({ tipo: "semanal", dias, hora });

describe("tareas programadas y documentos de evidencia (navegador sin ventana)", () => {
  it("panel con lo que espera permiso e historial, permiso desde el chat, y un PDF y un Word en la tarjeta de una Task", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Tareas programadas en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const script: Array<unknown[] | ((seen: string) => unknown[])> = [];
    let n = 0;
    const model = new MockLanguageModelV4({
      doStream: async (opts: { prompt: unknown }) =>
        ({
          stream: new ReadableStream({
            start(c) {
              const r = script[Math.min(n++, script.length - 1)];
              for (const p of typeof r === "function" ? r(JSON.stringify(opts.prompt)) : r) c.enqueue(p);
              c.close();
            },
          }),
        }) as never,
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
    let work!: Work;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, ai, onRoutes: (r) => (work = r.work) });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const { user } = await addMember(a, admin, "persona.demo@ejemplo.com", "Jonathan Contreras");
    await a.store.updateUser(user.id, { onboarded: true });
    await a.store.forgetDevices(user.id);
    const me = (await a.store.userById(user.id))!;
    const wsDir = a.workspaces.forUser(me).scratchDir;

    // Tres tareas programadas: una que arranca las Tasks del día, un recordatorio que ya corrió y una que etiqueta dos Tasks.
    const save = (x: object) => work.automations.save(me, automationSchema.parse(x));
    await save({ nombre: "Arrancar mis Tasks del día", cuando: weekly([1, 2, 3, 4, 5], "08:30"), hacer: { tipo: "azure", que: { filtro: { estado: "planeado", fecha: "inicia_hoy" } }, cambios: { estado: "en_curso" } } });
    const remind = await save({ nombre: "Revisar lo que entrego hoy", cuando: weekly([1, 2, 3, 4, 5], "16:30"), hacer: { tipo: "recordar", texto: "Revisa las Tasks con entrega hoy y sube su evidencia." } });
    await work.automations.runNow(me, remind.id);
    const deliver = await save({ nombre: "Etiquetar lo de la semana", cuando: weekly([5], "16:00"), hacer: { tipo: "azure", que: { items: [4102, 4103] }, cambios: { etiquetas: ["Revisión semanal"] } } });
    const first = await work.automations.runNow(me, deliver.id);
    expect(first.estado).toBe("espera");
    await work.automations.settle(me, first.id, "descartar");
    const waiting = await work.automations.runNow(me, deliver.id);
    expect(waiting.estado).toBe("espera");

    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
    cleanup.push(() => context.close());
    const page: Page = await context.newPage();
    page.setDefaultTimeout(120_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("persona.demo@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();

    // 1. El panel: arriba lo que espera permiso, luego las tareas con su próxima vez.
    await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
    const panel = page.getByRole("main");
    const wait = panel.locator(".auto-wait");
    await wait.getByText("#4102").first().waitFor();
    expect(await wait.innerText()).toMatch(/Etiquetar lo de la semana/);
    expect(await panel.locator(".auto", { hasText: "Revisar lo que entrego hoy" }).innerText()).toMatch(/Próxima:/);
    await shot(page, "linky-programadas-18b-1-panel");

    // 2. Su historial: lo que no se permitió y lo que espera.
    const row = panel.locator(".auto", { hasText: "Etiquetar lo de la semana" });
    await row.getByRole("button", { name: /^Espera tu permiso/ }).click();
    const history = row.locator(".auto-history > li");
    await history.nth(1).waitFor();
    expect(await history.allInnerTexts()).toEqual([expect.stringMatching(/Espera tu permiso/), expect.stringMatching(/No permitida/)]);
    await row.scrollIntoViewIfNeeded();
    await shot(page, "linky-programadas-18b-2-historial");
    await page.locator(".nav-btn--primary").click();

    // 3. Desde el chat: la tarjeta muestra lo que hará, y solo con Permitir se escribe en Azure.
    script.push(
      calls(["l1", "automatizaciones", {}]),
      (seen) => calls(["p1", "automatizacion_permitir", { ejecucion: runIn(seen), decision: "aplicar" }]),
      say("Listo: la #4102 y la #4103 quedaron con la etiqueta."),
    );
    await page.getByRole("textbox", { name: "Mensaje" }).fill("Permite la tarea programada que quedó esperando.");
    await page.getByRole("button", { name: "Enviar" }).click();
    const card = page.locator(".approval", { hasText: "Permitir: Etiquetar lo de la semana" });
    await card.waitFor();
    expect(await card.innerText()).toMatch(/#4102[\s\S]*#4103/);
    expect((await a.store.run(user.id, waiting.id))?.status).toBe("espera");
    await shot(page, "linky-programadas-18b-3-permiso-en-el-chat");
    await card.getByRole("button", { name: "Permitir", exact: true }).click();
    await page.getByText("quedaron con la etiqueta").waitFor();
    expect((await a.store.run(user.id, waiting.id))?.status).toBe("hecha");

    // 4. Un PDF y un Word como evidencia de una Task: la tarjeta los muestra con su ícono y van adjuntos.
    script.push(
      calls(["s1", "azure_style", { kind: "task", title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo" }]),
      (seen) => calls(...attachments(seen).map((f, i) => [`a${i}`, "attachment_path", { id: f.id }] as [string, string, unknown])),
      (seen) => calls(["t1", "azure_task_preview", { id: 4102, hours: 1, evidence: "Informe de cierre y acta de la reunión con el equipo", images: attachments(seen).map((f) => `${wsDir}/evidence/${f.id}/${f.name}`) }]),
      (seen) => calls(["w1", "azure_task_apply", { snapshot: hashes(seen).at(-1) }]),
      say("La Task #4102 queda con el informe y el acta adjuntos cuando la permitas."),
    );
    const input = page.locator('input[type="file"]');
    await input.setInputFiles([
      { name: "informe-de-cierre.pdf", mimeType: "application/pdf", buffer: fx.pdfOf("Informe de cierre") },
      { name: "acta-de-reunion.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: fx.docx(["Acta de la reunión de cierre", "Se revisó el tablero con el equipo y quedó aprobado."]) },
    ]);
    await page.locator(".composer__files .chip--done").nth(1).waitFor();
    await page.getByRole("textbox", { name: "Mensaje" }).fill("Adjunta el informe y el acta a la Task del tablero.");
    await page.getByRole("button", { name: "Enviar" }).click();
    const docs = page.locator(".approval", { hasText: "acta-de-reunion.docx" });
    await docs.locator(".evidence__item").nth(1).waitFor();
    expect(await docs.locator(".evidence__item").allInnerTexts()).toEqual([expect.stringContaining("informe-de-cierre.pdf"), expect.stringContaining("acta-de-reunion.docx")]);
    expect(await docs.locator(".evidence__thumb img").count()).toBe(0);
    expect(await docs.innerText()).toMatch(/2 documento\(s\)/);
    await page.setViewportSize({ width: 1280, height: 1300 });
    await docs.scrollIntoViewIfNeeded();
    await shot(page, "linky-programadas-18b-4-documentos-en-la-tarjeta");

    // 5. Antes de permitir, el Word se abre en el visor.
    await docs.getByRole("button", { name: "Abrir acta-de-reunion.docx" }).click();
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    await viewer.getByText("acta-de-reunion.docx").first().waitFor();
    await page.waitForTimeout(2500); // la vista del documento termina de dibujarse
    await shot(page, "linky-programadas-18b-5-vista-previa-word");
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "detached" });

    await docs.getByRole("button", { name: "Permitir", exact: true }).click();
    await expect.poll(async () => (await docs.locator("pre").allTextContents()).join(" "), { timeout: 120_000 }).toMatch(/2 documento\(s\) adjunto\(s\) en la Task/);
    expect(pageErrors).toEqual([]);
  }, 400_000);
  it("hoja sin IA cuando una Task cambia de estado, y un pedido programado que se permite desde el aviso", async (ctx) => {
    if (!ui) ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const script: Array<unknown[] | ((seen: string) => unknown[])> = [];
    let n = 0;
    const model = new MockLanguageModelV4({
      doStream: async (opts: { prompt: unknown }) =>
        ({
          stream: new ReadableStream({
            start(c) {
              const r = script[Math.min(n++, script.length - 1)];
              for (const p of typeof r === "function" ? r(JSON.stringify(opts.prompt)) : r) c.enqueue(p);
              c.close();
            },
          }),
        }) as never,
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
    // La hoja vinculada se lee y se escribe por el puente de Google: aquí, uno de mentiras con la vista previa de siempre.
    const prepared: string[][] = [];
    const sheets = {
      read: async () => ({ hoja: "Seguimiento del área", pestana: "Avance", columnas: { A: "Actividad", B: "Observación", O: "Avance" }, filas: [{ fila: 7, A: "Consulta de solicitudes por canal", B: "Task 4101", O: "1" }], ultimaFila: 9 }),
      prepare: async (_u: unknown, q: { cambios: Array<{ celda: string; valor?: unknown }> }) => {
        const resumen = ["Hoja «Seguimiento del área», pestaña «Avance»", ...q.cambios.map((c) => `${c.celda} · Avance · Consulta de solicitudes por canal: 1 → ${String(c.valor)}`)];
        prepared.push(resumen);
        return { id: `vista-${prepared.length}`, snapshotHash: `huella-${prepared.length}`, resumen, avisos: [] };
      },
      apply: async () => ({ ok: true, text: "{}", outcome: ["1 celda en «Seguimiento del área»"] }),
    };
    let work!: Work;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, ai, onRoutes: (r) => (work = r.work), workOptions: { sheets: () => sheets as never } });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const { user } = await addMember(a, admin, "persona.demo@ejemplo.com", "Jonathan Contreras");
    await a.store.updateUser(user.id, { onboarded: true });
    await a.store.forgetDevices(user.id);
    await a.store.addSheet(user.id, { archivo: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd", titulo: "Seguimiento del área", pestanas: [{ gid: 0, nombre: "Avance", encabezado: 1, columnas: ["Actividad", "Observación", "Responsable", "Avance"], filas: 40 }] });
    const me = (await a.store.userById(user.id))!;

    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 1000 } });
    cleanup.push(() => context.close());
    const page: Page = await context.newPage();
    page.setDefaultTimeout(120_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("persona.demo@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();

    // 6. El editor: cuando una Task pase a Entregado, en la hoja, en su fila, la columna Avance en 2.
    await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
    const panel = page.getByRole("main");
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    const node = (name: RegExp) => panel.locator(".flow-canvas .fnode__main").and(panel.getByRole("button", { name }));
    await panel.getByRole("region", { name: "Catálogo de nodos" }).getByRole("button", { name: /^Actualizar una hoja/ }).click();
    await node(/^Disparador:/).click();
    await panel.getByRole("radio", { name: /Cambia de estado/ }).click();
    await panel.getByLabel("A", { exact: true }).click();
    await page.getByRole("option", { name: "Entregado", exact: true }).click();
    await node(/^Paso 1:/).click();
    await panel.getByLabel("Hoja", { exact: true }).click();
    await page.getByRole("option", { name: "Seguimiento del área" }).click();
    await panel.getByLabel("Busca la fila donde la columna").click();
    await page.getByRole("option", { name: "Observación" }).click();
    await panel.getByLabel("Pon en la columna").click();
    await page.getByRole("option", { name: "Avance" }).click();
    await panel.getByLabel("El valor").fill("2");
    await panel.locator(".flow-inspector").getByRole("button", { name: "Cerrar la configuración" }).click();
    await panel.getByRole("textbox", { name: "Nombre", exact: true }).fill("Avance al entregar");
    await panel.getByRole("button", { name: "Ajustes del flujo" }).click();
    await panel.locator(".flow-sentence").getByText(/Cuando una Task tuya pase a «Entregado»/).waitFor();
    await shot(page, "linky-programadas-18b-6-hoja-al-cambiar-de-estado");
    await panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await panel.getByRole("button", { name: "Guardado" }).waitFor();
    await panel.getByRole("button", { name: "Automatizaciones" }).click();
    const rule = panel.locator(".auto", { hasText: "Avance al entregar" });
    await rule.getByText("Atenta a los cambios de estado").waitFor();
    expect(await rule.getByRole("button", { name: "Ejecutar ahora" }).count()).toBe(0);

    // La #4102 estaba en curso la vez anterior y ahora está entregada: la vista previa de la hoja espera permiso.
    const saved = (await a.store.automations(me.id)).find((x) => x.body.nombre === "Avance al entregar")!;
    expect(saved.body.cuando).toMatchObject({ tipo: "cambio", a: "entregado" });
    await a.store.updateAutomation(me.id, saved.id, { ...saved.body, estados: { ...saved.body.estados, 4101: "en_curso" } }, null);
    work.automations.nudge(me.id);
    await work.automations.tick();
    await work.automations.idle();
    const wait = panel.locator(".auto-wait", { hasText: "Avance al entregar" });
    await wait.getByText("O7 · Avance").waitFor();
    await shot(page, "linky-programadas-18b-7-hoja-espera-permiso");
    await wait.getByRole("button", { name: "Permitir", exact: true }).click();
    await wait.waitFor({ state: "detached" });
    // Fuera de Automatizaciones (con la lista a la vista, sus avisos ya se dan por vistos).
    await page.locator(".nav-btn--primary").click();

    // 8. Un pedido programado deja lista la vista previa de una Task: se permite desde Avisos, sin abrir el chat.
    script.push(
      calls(["t1", "azure_task_preview", { id: 4102, hours: 1, evidence: "Consulta revisada con el equipo" }]),
      (seen) => calls(["w1", "azure_task_apply", { snapshot: hashes(seen).at(-1) }]),
      say("Listo: la #4102 quedó con su hora."),
    );
    const ask = await work.automations.save(me, automationSchema.parse({ nombre: "Registrar la hora de la consulta", cuando: weekly([1, 2, 3, 4, 5], "17:30"), hacer: { tipo: "pedido", texto: "Suma una hora a la #4102 con la evidencia de hoy." } }));
    await work.automations.runNow(me, ask.id);
    await work.automations.idle();
    expect((await a.store.runs(me.id, { automationId: ask.id }))[0]).toMatchObject({ status: "espera" });
    await page.locator(".nav-btn", { hasText: "Avisos" }).click();
    const notices = page.getByRole("dialog", { name: "Avisos" });
    const item = notices.locator("li", { hasText: "Registrar la hora de la consulta" }).first();
    await item.getByRole("button", { name: "Permitir", exact: true }).waitFor();
    await shot(page, "linky-programadas-18b-8-permitir-desde-el-aviso");
    await item.getByRole("button", { name: "Permitir", exact: true }).click();
    await expect.poll(async () => (await a.store.runs(me.id, { automationId: ask.id }))[0]?.status, { timeout: 120_000 }).toBe("hecha");
    expect((await a.store.runs(me.id, { automationId: ask.id }))[0].body.detail).toEqual(["Listo: la #4102 quedó con su hora."]);
    await item.getByRole("button", { name: "Permitir", exact: true }).waitFor({ state: "detached" });
    expect(pageErrors).toEqual([]);
  }, 400_000);
});
