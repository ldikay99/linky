/**
 * Videos desde la interfaz compilada, en un Chrome o Edge real sin ventana y con el servidor real: se comprimen en el navegador mientras el
 * chat sigue, se recorta uno largo, se quita el sonido, se ve en el visor y va como evidencia a una Task con su permiso. El modelo es
 * simulado y Azure es el doble del CLI. Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, type TestContext } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import type { BrowserContextOptions, Page } from "playwright-core";
import { USO_TOPES } from "../shared/limits.js";
import { MSG } from "../shared/messages.js";
import type { Ai } from "../server/ai/providers.js";
import { readVideo } from "../server/files/extract/video.js";
import { createFiles } from "../server/files/files.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";
import { phone, videoOf } from "./video-fixtures.js";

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
const MB = 1024 * 1024;
const mp4 = (name: string, buffer: Buffer) => ({ name, mimeType: "video/mp4", buffer });

async function open(ctx: TestContext, options: BrowserContextOptions = {}) {
  if (!ui) {
    process.stdout.write("\n  Videos en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
    ctx.skip();
  }
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const script: Array<unknown[] | ((seen: string) => unknown[])> = [say("Listo.")];
  const seen: string[] = [];
  const model = new MockLanguageModelV4({
    doStream: async (opts: { prompt: unknown }) => {
      seen.push(JSON.stringify(opts.prompt));
      const r = script.length > 1 ? script.shift()! : script[0];
      return {
        stream: new ReadableStream({
          start(c) {
            for (const p of typeof r === "function" ? r(seen.at(-1)!) : r) c.enqueue(p);
            c.close();
          },
        }),
      } as never;
    },
  });
  const ai: Ai = { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
  const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, ai });
  await a.app.listen({ host: "127.0.0.1", port });
  cleanup.push(() => a.app.close());
  const admin = await bootstrapAdmin(a);
  const { user } = await addMember(a, admin, "persona@ejemplo.com", "Persona de Prueba");
  await a.store.updateUser(user.id, { onboarded: true });
  const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 860 }, ...options });
  cleanup.push(() => context.close());
  const page: Page = await context.newPage();
  page.setDefaultTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Lo que de verdad sale del equipo de la persona.
  const uploads: number[] = [];
  page.on("requestfinished", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/files")) void r.response().then(async (x) => uploads.push(((await x!.json()) as { size?: number }).size ?? -1));
  });
  const enter = async (p = page) => {
    await p.goto(origin);
    await p.getByLabel("Correo").fill("persona@ejemplo.com");
    await p.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await p.getByRole("button", { name: "Entrar" }).click();
    await p.getByRole("textbox", { name: "Mensaje" }).waitFor();
  };
  await enter();
  const files = createFiles(a.t.dir, a.t.keys, a.store);
  return { a, admin, user, page, context, script, seen, errors, uploads, files, scratch: a.workspaces.forUser((await a.store.userById(user.id))!).scratchDir, chips: page.locator(".composer__files .chip"), input: page.locator('input[type="file"]'), box: page.getByRole("textbox", { name: "Mensaje" }) };
}

const limit = async (w: Awaited<ReturnType<typeof open>>, video: number) => (await w.admin.req("PUT", "/api/admin/uso/topes", { ...Object.fromEntries(Object.entries(USO_TOPES).map(([k, v]) => [k, v.def])), video })).status;

describe("videos desde la interfaz (navegador sin ventana)", () => {
  it("uno más pesado que el límite se comprime aquí mientras el chat sigue; se quita el sonido, se ve y va a una Task con su permiso", async (ctx) => {
    const w = await open(ctx);
    const { page, chips, input, box } = w;
    const heavy = await videoOf(40, { fps: 5, audio: true, pad: 150_000 });
    expect(heavy.length).toBeGreaterThan(25 * MB);
    await input.setInputFiles([mp4("revision del tablero.mp4", heavy)]);
    await page.getByText(/Comprimiendo \d+%/).waitFor();
    await shot(page, "video-1-comprimiendo");

    // Mientras tanto se puede escribir y enviar: el video se queda en el cuadro para el siguiente mensaje.
    await box.fill("Hola, ya te paso el video.");
    await page.getByRole("button", { name: "Enviar" }).click();
    await page.getByText("Listo.").waitFor();
    expect(await chips.count()).toBe(1);

    const chip = page.locator(".chip--done");
    await chip.waitFor();
    expect(await chip.innerText()).toMatch(/revision del tablero\.mp4\s+[\d.,]+ (KB|MB) de [\d.,]+ MB · 0:40 · solo evidencia/);
    // Solo subió el resultado.
    await expect.poll(() => w.uploads.length).toBe(1);
    expect(w.uploads[0]).toBeLessThan(3 * MB);
    await shot(page, "video-2-listo");

    await chip.getByRole("button", { name: "Quitar sonido" }).click();
    await page.getByRole("button", { name: "Poner sonido" }).waitFor();
    await page.locator(".chip--done").waitFor();
    await expect.poll(() => w.uploads.length).toBe(2);
    expect(w.uploads[1]).toBeLessThan(w.uploads[0]);

    // Va como evidencia de una Task: la tarjeta lo muestra y se escribe solo con su permiso.
    const of = (seen: string) => /Adjunto id=([0-9a-f-]{36}) nombre=\\"([^"\\]+\.mp4)\\"/.exec(seen)!;
    w.script.splice(
      0,
      w.script.length,
      calls(["s1", "azure_style", { kind: "task", title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo" }]),
      (s) => calls(["a1", "attachment_path", { id: of(s)[1] }]),
      (s) => calls(["p1", "azure_task_preview", { parent: 4100, title: "Revisar tablero - Datos", description: "Se revisó el tablero.", estimate: 3, completed: 2, tags: "Equipo Datos", evidence: "Tablero revisado", images: [`${w.scratch}/evidence/${of(s)[1]}/${of(s)[2]}`], date: "2026-12-03" }]),
      (s) => calls(["w1", "azure_task_apply", { snapshot: [...s.matchAll(/snapshotHash\\*":\s*\\*"([0-9a-f]{64})/g)].at(-1)![1] }]),
      say("Quedó la Task con el video."),
    );
    await box.fill("Crea la Task con este video de evidencia.");
    await page.getByRole("button", { name: "Enviar" }).click();
    const card = page.locator(".approval").first();
    await card.waitFor();
    expect(await card.locator(".evidence__item").allInnerTexts()).toEqual([expect.stringContaining("revision del tablero.mp4")]);
    expect(await card.innerText()).toMatch(/1 video\(s\)/);
    await card.scrollIntoViewIfNeeded();
    await shot(page, "video-3-tarjeta");

    // El modelo solo supo el nombre, la duración y el peso.
    const told = w.seen.join("\n");
    expect(told).toMatch(/dura 0:40 y pesa/);
    expect(told).toMatch(/no los mira, no los escucha ni los transcribe/);
    expect(told).not.toMatch(/"mediaType":"video|video\/mp4\\*","data/);

    // En el visor se reproduce de verdad.
    await card.getByRole("button", { name: /Abrir revision del tablero/ }).click();
    const player = page.locator(".viewer video");
    await player.waitFor();
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => [v.readyState >= 1, Math.round(v.duration), v.videoWidth])).toEqual([true, 40, 320]);
    await shot(page, "video-4-visor");
    await page.keyboard.press("Escape");
    await card.getByRole("button", { name: /^Permitir/ }).click();
    await page.getByText("Quedó la Task con el video.").waitFor();
    expect(w.errors).toEqual([]);
  }, 300_000);

  it("uno más largo que el máximo no empieza: dice cuánto dura y se recorta ahí mismo, sin subir el original", async (ctx) => {
    const w = await open(ctx);
    const { page, input } = w;
    expect((await limit(w, 30))).toBe(200);
    await input.setInputFiles([mp4("justo.mp4", await videoOf(30))]);
    await page.locator(".chip--done").waitFor();
    await page.getByRole("button", { name: "Quitar justo.mp4" }).click();
    const before = w.uploads.length;

    await input.setInputFiles([mp4("demo.mp4", await videoOf(75, { fps: 5, audio: true }))]);
    const chip = page.locator(".chip--error");
    await chip.waitFor();
    expect(await chip.innerText()).toContain(MSG.videoLong("demo.mp4", 75, 30));
    expect(await chip.getByRole("button", { name: "Reintentar" }).count()).toBe(0);
    await chip.getByRole("button", { name: "Recortar" }).click();
    const dialog = page.getByRole("dialog", { name: "Recortar video" });
    await dialog.waitFor();
    expect(await dialog.innerText()).toMatch(/Dura 1:15 y el máximo es 0:30/);
    await dialog.getByRole("slider", { name: "Inicio" }).fill("20");
    // Al alargar el final más de lo permitido, el inicio se corre: el tramo nunca se pasa.
    await dialog.getByRole("slider", { name: "Fin" }).fill("60");
    expect(await dialog.getByRole("slider", { name: "Inicio" }).inputValue()).toBe("30");
    await dialog.getByRole("slider", { name: "Inicio" }).fill("48");
    expect(await dialog.getByText("Quedan 0:12").count()).toBe(1);
    await shot(page, "video-5-recortar");
    await expect.poll(() => w.uploads.length).toBe(before);
    await dialog.getByRole("button", { name: "Recortar y comprimir" }).click();
    await page.locator(".chip--done").waitFor();
    expect(await page.locator(".chip--done").innerText()).toContain("0:12 · solo evidencia");
    await expect.poll(() => w.uploads.length).toBe(before + 1);
    expect(w.errors).toEqual([]);
  }, 300_000);

  it("el de un celular llega derecho y sin ubicación; tres a la vez se quedan en dos; uno dañado se explica y no se sube", async (ctx) => {
    const w = await open(ctx);
    const { page, input } = w;
    const whole = await videoOf(20);
    await input.setInputFiles([mp4("danado.mp4", whole.subarray(0, 900))]);
    await page.locator(".chip--error", { hasText: MSG.videoDamaged("danado.mp4") }).waitFor();
    await page.getByRole("button", { name: "Quitar danado.mp4" }).click();
    await input.setInputFiles([mp4("danado.mp4", Buffer.from(whole).fill(0x55, 3_000))]);
    await page.locator(".chip--error", { hasText: MSG.videoFailed("danado.mp4") }).waitFor();
    expect(await page.getByRole("button", { name: "Reintentar" }).count()).toBe(1);
    expect(w.uploads).toEqual([]);
    await page.getByRole("button", { name: "Quitar danado.mp4" }).click();

    await input.setInputFiles([mp4("uno.mp4", phone()), mp4("dos.mp4", phone()), mp4("tres.mp4", phone())]);
    await page.locator(".chip--done").nth(1).waitFor();
    expect(await page.locator(".chip--error").innerText()).toContain(MSG.tooManyVideos);
    await w.box.fill("Dos videos del celular");
    await page.getByRole("button", { name: "Enviar" }).click();
    await page.locator(".msg--user .att").nth(1).waitFor();
    const conv = (await w.a.store.conversationIds(w.user.id))[0];
    for (const id of await w.a.store.conversationFiles(w.user.id, conv)) {
      const { bytes } = (await w.files.read(w.user.id, id))!;
      for (const secret of ["+10.0000", "Telefono de prueba"]) expect(bytes.includes(secret)).toBe(false);
      expect(await readVideo(bytes)).toMatchObject({ width: 180, height: 320 });
    }
    expect(w.errors).toEqual([]);
  }, 300_000);

  it("si el navegador no puede comprimir, entra lo que ya cabe y de lo demás se dice qué hacer", async (ctx) => {
    const w = await open(ctx);
    const { page, input } = w;
    await page.route(/compress\.worker.*\.js/, async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, body: `self.VideoEncoder = undefined;\n${await res.text()}` });
    });
    await input.setInputFiles([mp4("liviano.mp4", await videoOf(20, { audio: true, pad: 100_000 }))]);
    await page.locator(".chip--done").waitFor();
    await input.setInputFiles([mp4("pesado.mp4", await videoOf(40, { fps: 5, pad: 150_000 }))]);
    await page.locator(".chip--error").waitFor();
    expect(await page.locator(".chip--error").innerText()).toContain(MSG.videoBrowser("pesado.mp4", 25));
    await expect.poll(() => w.uploads.length).toBe(1);
  }, 300_000);

  it("cancelar a mitad no deja nada subido ni trabajando, y en un celular (emulado) cabe todo", async (ctx) => {
    const w = await open(ctx, { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
    const { page, input } = w;
    expect((await limit(w, 60))).toBe(200);
    const clip = await videoOf(58, { fps: 15, pad: 40_000 });
    await input.setInputFiles([mp4("grabacion.mp4", clip)]);
    await page.getByText(/Comprimiendo|Revisando/).waitFor();
    await expect.poll(() => page.workers().length).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Quitar grabacion.mp4" }).click();
    await expect.poll(() => page.workers().length).toBe(0);
    expect(w.uploads).toEqual([]);

    await input.setInputFiles([mp4("larga.mp4", await videoOf(75))]);
    await page.getByRole("button", { name: "Recortar" }).click();
    const dialog = page.getByRole("dialog", { name: "Recortar video" });
    await dialog.waitFor();
    await shot(page, "video-6-celular");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await dialog.getByRole("button", { name: "Recortar y comprimir" }).click();
    await page.locator(".chip--done").waitFor();
    expect(await page.locator(".chip--done").innerText()).toContain("1:00 · solo evidencia");
    expect(w.errors).toEqual([]);
  }, 300_000);

  it("el admin cambia la duración máxima desde el panel", async (ctx) => {
    const w = await open(ctx);
    const boss = (await w.a.store.listUsers()).find((u) => u.email === "admin@empresa.co")!;
    await w.a.store.updateUser(boss.id, { onboarded: true });
    const context = await ui!.browser.newContext({ locale: "es-CO", viewport: { width: 1280, height: 900 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    await page.goto(w.page.url());
    await page.getByLabel("Correo").fill("admin@empresa.co");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.locator(".user-btn").click();
    await page.getByRole("menuitem", { name: "Inteligencia artificial" }).click();
    const panel = page.getByRole("dialog", { name: "Inteligencia artificial" });
    const field = panel.getByLabel("Segundos por video");
    await field.waitFor();
    expect(await field.inputValue()).toBe("180");
    await field.fill("20");
    await panel.getByRole("button", { name: "Guardar topes" }).click();
    await panel.getByText("Segundos por video: un número entero de 30 a 600.").waitFor();
    await field.fill("300");
    await panel.getByRole("button", { name: "Guardar topes" }).click();
    await page.getByText("Guardado. Rige desde el próximo mensaje.").waitFor();
    await field.scrollIntoViewIfNeeded();
    await shot(page, "video-7-admin");
    expect((await w.admin.req("GET", "/api/files/video-limit")).body).toEqual({ seconds: 300 });
  }, 300_000);
});
