/**
 * Archivos desde la interfaz compilada, en un Chrome o Edge sin ventana y con el servidor real: varios formatos adjuntos
 * (con lo que el servidor hizo con cada uno), un comprimido rechazado con su mensaje, y la tarjeta de permiso de dos
 * Tasks con sus fotos de evidencia, que se pasan de una a otra antes de permitir. El modelo es simulado y Azure es el
 * doble del CLI: nada llama a un servicio real. Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda
 * capturas.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import type { Page } from "playwright-core";
import type { Ai } from "../server/ai/providers.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";
import * as fx from "./archivos-fixtures.js";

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

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const calls = (...c: Array<[string, string, unknown]>) => [...c.map(([id, toolName, input]) => ({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) })), finish("tool-calls")];
const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];
const hashes = (seen: string) => [...seen.matchAll(/snapshotHash\\*":\s*\\*"([0-9a-f]{64})/g)].map((m) => m[1]);
/** Los adjuntos de la conversación como los ve el modelo: id y nombre. */
const attachments = (seen: string) => [...seen.matchAll(/Adjunto id=([0-9a-f-]{36}) nombre=\\"([^"\\]+)\\"/g)].map((m) => ({ id: m[1], name: m[2] }));

const task = (title: string, image: string) => ({
  parent: 4100,
  title,
  description: "Se publicaron los indicadores de solicitudes por canal.",
  estimate: 3,
  completed: 2,
  tags: "Equipo Datos",
  evidence: "Tablero revisado con el equipo",
  images: [image],
  date: "2026-12-03",
});

describe("archivos desde la interfaz (navegador sin ventana)", () => {
  it("formatos adjuntos, comprimido rechazado y fotos de evidencia por Task en la tarjeta de permiso", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Archivos en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const script: Array<unknown[] | ((seen: string) => unknown[])> = [];
    const wsOf: { dir?: string } = {};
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
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, ai });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const { user } = await addMember(a, admin, "jonathan.contreras@ejemplo.com", "Jonathan Contreras");
    await a.store.updateUser(user.id, { onboarded: true });
    wsOf.dir = a.workspaces.forUser((await a.store.userById(user.id))!).scratchDir;

    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
    cleanup.push(() => context.close());
    const page: Page = await context.newPage();
    page.setDefaultTimeout(120_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("jonathan.contreras@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    const input = page.locator('input[type="file"]');
    const chips = page.locator(".composer__files .chip");

    const file = (name: string, mimeType: string, buffer: Buffer) => ({ name, mimeType, buffer });

    // 1. Un comprimido se rechaza con un mensaje claro, aunque se llame .pdf.
    await input.setInputFiles([file("entrega-final.pdf", "application/pdf", fx.zip({ "a.txt": new TextEncoder().encode("hola") }))]);
    const bad = page.locator(".composer__files .chip--error");
    await bad.waitFor();
    expect(await bad.innerText()).toMatch(/entrega-final\.pdf.*comprimido \(zip\), aunque su nombre diga \.pdf/s);
    expect(await bad.getByRole("button", { name: "Reintentar" }).count()).toBe(0);
    // El aviso flotante se va solo; lo que queda en el chip es el mensaje.
    await page.locator(".toast").first().waitFor({ state: "hidden" });
    await shot(page, "linky-archivos-17-1-comprimido-rechazado");
    await bad.getByRole("button", { name: /Quitar/ }).click();

    // 2. Varios formatos a la vez: lo que el servidor hizo con cada uno queda a la vista en su chip.
    await input.setInputFiles([
      file("IMG_2041.HEIC", "image/heic", fx.fixture("foto.heic")),
      file("informe-avance.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", fx.docx(["Informe de avance"])),
      file("horas-diciembre.xls", "application/vnd.ms-excel", fx.fixture("tabla.xls")),
      file("tablero.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", fx.pptx([["Tablero"]])),
      file("revision.eml", "message/rfc822", Buffer.from(fx.eml)),
      file("nota-de-voz.wav", "audio/wav", fx.wav()),
      file("propuesta.pages", "application/octet-stream", fx.iwork({ name: "preview.jpg", bytes: fx.fixture("vista.jpg") })),
    ]);
    await page.locator(".composer__files .chip--done").nth(6).waitFor();
    const text = await chips.allInnerTexts();
    expect(text.join("\n")).toContain("IMG_2041.jpg");
    expect(text.join("\n")).toContain("HEIC convertida a JPEG");
    expect(await chips.count()).toBe(7);
    await shot(page, "linky-archivos-17-2-formatos-adjuntos");

    // 3. Se envían; el chat muestra cada archivo con su icono y el asistente responde.
    script.push(say("Recibí los siete archivos. Dime qué quieres que haga con ellos."));
    await page.getByRole("textbox", { name: "Mensaje" }).fill("Estos son los archivos de hoy.");
    await page.getByRole("button", { name: "Enviar" }).click();
    await page.getByText("Recibí los siete archivos").waitFor();
    expect(await page.locator(".msg--user .att").count()).toBe(7);
    await shot(page, "linky-archivos-17-3-chat-con-archivos");

    // 4. Dos Tasks con una foto cada una: la tarjeta de permiso dice qué foto va a qué Task.
    script.push(
      calls(["s1", "azure_style", { kind: "task", title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo" }]),
      (seen) => {
        const [one, two] = attachments(seen).filter((f) => f.name.startsWith("captura-")).slice(-2);
        return calls(["a1", "attachment_path", { id: one.id }], ["a2", "attachment_path", { id: two.id }]);
      },
      (seen) => {
        const [one, two] = attachments(seen).filter((f) => f.name.startsWith("captura-")).slice(-2);
        const at = (f: { id: string; name: string }) => `${wsOf.dir}/evidence/${f.id}/${f.name}`;
        return calls(["p1", "azure_task_preview", task("Publicar indicadores por canal - Datos", at(one))], ["p2", "azure_task_preview", task("Revisar tablero de solicitudes - Datos", at(two))]);
      },
      (seen) => {
        const [one, two] = hashes(seen);
        return calls(["w1", "azure_task_apply", { snapshot: one }], ["w2", "azure_task_apply", { snapshot: two }]);
      },
      say("Dejé las dos Tasks listas para que las permitas."),
    );
    await input.setInputFiles([file("captura-tablero.png", "image/png", fx.fixture("foto.png")), file("captura-reporte.jpg", "image/jpeg", fx.fixture("vista.jpg"))]);
    await page.locator(".composer__files .chip--done").nth(1).waitFor();
    await page.getByRole("textbox", { name: "Mensaje" }).fill("Crea una Task por cada captura, con su foto como evidencia.");
    await page.getByRole("button", { name: "Enviar" }).click();
    const cards = page.locator(".approval");
    await cards.nth(1).waitFor();
    await page.locator(".approval .evidence__thumb img").nth(1).waitFor();
    const first = cards.nth(0);
    const second = cards.nth(1);
    expect(await first.innerText()).toContain("Publicar indicadores por canal - Datos");
    expect(await first.locator(".evidence__item").allInnerTexts()).toEqual([expect.stringContaining("captura-tablero.png")]);
    expect(await second.locator(".evidence__item").allInnerTexts()).toEqual([expect.stringContaining("captura-reporte.jpg")]);
    // Una ventana alta para que las dos tarjetas quepan en la captura.
    await page.setViewportSize({ width: 1280, height: 1500 });
    await first.scrollIntoViewIfNeeded();
    await shot(page, "linky-archivos-17-4-tarjeta-fotos-por-task");

    // 5. Antes de permitir, la persona pasa una foto a la otra Task: la tarjeta se rehace con el cambio.
    await first.getByRole("combobox", { name: "Pasar captura-tablero.png a otra Task" }).click();
    await page.getByRole("option").first().click();
    await second.locator(".evidence__item").nth(1).waitFor();
    expect(await first.locator(".evidence__item").count()).toBe(0);
    expect(await first.innerText()).toContain("Esta Task no lleva evidencias");
    expect(await second.locator(".evidence__item").allInnerTexts()).toEqual([expect.stringContaining("captura-reporte.jpg"), expect.stringContaining("captura-tablero.png")]);
    expect(await second.innerText()).toMatch(/2 imagen\(es\)/);
    await shot(page, "linky-archivos-17-5-foto-pasada-a-otra-task");

    expect(pageErrors).toEqual([]);
  }, 400_000);
});
