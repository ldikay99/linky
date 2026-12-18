/**
 * Una página pesada («tipo vidrio»: degradados, seis backdrop-filter y sombras con brillo) en el visor real, en Chrome o Edge sin ventana:
 * abrir y cerrar no traban la pantalla. Mide cuánto tarda en verse y en irse, y el cuadro más largo de la interfaz mientras tanto.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta>, una captura de la página en el visor. Con LINKY_E2E_MEDIDA=<archivo> agrega ahí las medidas (ms, mediana de cinco páginas abiertas por primera vez). Sin Chrome ni Edge se salta.
 */
import { appendFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, type Ui } from "./e2e/ui.js";
import { FAST, GOOD, ORIGIN, bootstrapAdmin, makeApp } from "./harness.js";
import { VIDRIO } from "./html-ejemplos.js";
import { closeTestStores } from "./stores.js";

const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(async () => {
  await ui?.close();
}, 120_000);

/** Cuadros de la interfaz: se anotan desde ya y se leen después. */
const watchFrames = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __cuadros: number[] };
    w.__cuadros = [];
    const tick = (t: number) => {
      w.__cuadros.push(t);
      if (w.__cuadros.length < 2_000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
const framesSince = (page: Page, from: number) =>
  page.evaluate((from) => {
    const f = (window as unknown as { __cuadros: number[] }).__cuadros.filter((t) => t >= from);
    let worst = 0;
    for (let i = 1; i < f.length; i++) worst = Math.max(worst, f[i] - f[i - 1]);
    return worst;
  }, from);
const twoFrames = (page: Page) => page.evaluate(() => new Promise<number>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now())))));
const now = (page: Page) => page.evaluate(() => performance.now());
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

describe("una página pesada en el visor", () => {
  it("abre y cierra sin trabar la pantalla", async (ctx) => {
    if (!ui) ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: ui!.dist });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "ana@ejemplo.com", "Ana Prueba");
    await a.store.updateUser((await a.store.userByEmail("ana@ejemplo.com"))!.id, { onboarded: true });
    const c = await ui!.browser.newContext({ locale: "es-CO", viewport: { width: 1366, height: 860 } });
    cleanup.push(() => c.close());
    const page = await c.newPage();
    page.setDefaultTimeout(30_000);
    await page.goto(origin);
    await page.getByLabel("Correo").fill("ana@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    // Cinco páginas distintas: cada una se abre por primera vez, como pasa con lo que entrega la asistente.
    const names = ["avance", "balance", "cierre", "datos", "estado"];
    for (const n of names) {
      await page.locator('.composer input[type="file"]').setInputFiles({ name: `${n}.html`, mimeType: "text/html", buffer: Buffer.from(VIDRIO.replaceAll("Avance del trimestre", `Avance ${n}`)) });
      await page.locator(".chip--done", { hasText: n }).waitFor();
    }
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    // El primer toque de la sesión prepara el sonido de los avisos: no es parte de abrir el visor.
    await page.getByRole("textbox", { name: "Mensaje" }).click();
    await watchFrames(page);

    const open: number[] = [], close: number[] = [], openJank: number[] = [], closeJank: number[] = [];
    for (const n of names) {
      const t0 = await now(page);
      const loaded = page.waitForEvent("framenavigated", { predicate: (f) => /\/page\/vista$/.test(f.url()) });
      await page.locator(".chip--done", { hasText: n }).locator(".chip__body").click();
      await viewer.waitFor();
      const frame = await loaded;
      await frame.getByRole("heading", { name: `Avance ${n}` }).waitFor();
      await viewer.locator(".v-web__frame").waitFor({ state: "visible" });
      const t1 = await twoFrames(page);
      open.push(t1 - t0);
      if (SHOTS && n === names[0]) {
        await mkdir(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, "linky-html-vidrio-en-el-visor.png") });
      }
      await page.waitForTimeout(500);
      openJank.push(await framesSince(page, t0));
      const t2 = await now(page);
      // Apenas empieza a salir, la página ya no se pinta: la animación de salida no la repinta en cada cuadro.
      const hidden = page.evaluate(
        () =>
          new Promise<string>((r) => {
            const look = () => {
              const o = document.querySelector(".overlay");
              if (o && !o.classList.contains("is-open")) r(getComputedStyle(document.querySelector(".v-web__frame")!).visibility);
              else requestAnimationFrame(look);
            };
            requestAnimationFrame(look);
          }),
      );
      await page.keyboard.press("Escape");
      expect(await hidden).toBe("hidden");
      await page.locator(".overlay").waitFor({ state: "detached" });
      const t3 = await twoFrames(page);
      close.push(t3 - t2);
      await page.waitForTimeout(300);
      closeJank.push(await framesSince(page, t2));
    }
    const m = { abrir: Math.round(median(open)), cerrar: Math.round(median(close)), cuadroMasLargoAlAbrir: Math.round(median(openJank)), cuadroMasLargoAlCerrar: Math.round(median(closeJank)) };
    if (process.env.LINKY_E2E_MEDIDA) appendFileSync(process.env.LINKY_E2E_MEDIDA, `${JSON.stringify({ ...m, abrirCadaUna: open.map(Math.round), cerrarCadaUna: close.map(Math.round), cuadroAlAbrir: openJank.map(Math.round), cuadroAlCerrar: closeJank.map(Math.round) })}\n`);
    // Topes holgados: con toda la suite corriendo a la vez el equipo va más lento. Las medidas finas salen con LINKY_E2E_MEDIDA.
    expect(m.abrir).toBeLessThan(6_000);
    expect(m.cerrar).toBeLessThan(1_500);
    expect(m.cuadroMasLargoAlCerrar).toBeLessThan(500);
  }, 240_000);
});
