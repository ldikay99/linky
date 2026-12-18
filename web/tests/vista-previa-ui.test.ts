/**
 * Vista previa en el chat, en Chrome o Edge sin ventana con el servidor real y el modelo simulado: lo que entrega la asistente (Word,
 * PDF, Excel, PowerPoint, diagrama, página web de vidrio y código) se ve en su tarjeta con la primera página, lámina u hoja viva; lo
 * que adjunta la persona (PDF, Word, Excel, CSV, PowerPoint, página web, texto e imagen) va con su miniatura. Clic abre el visor. Las
 * miniaturas se arman al acercarse a la pantalla, y la de una página web va en el marco aislado de siempre, sin guiones ni desenfoques.
 * Datos ficticios. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas (linky-vista-previa-*.png). Sin Chrome ni Edge se salta.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildDocument } from "../server/documents/index.js";
import { encodePng } from "../server/files/extract/images.js";
import { AUTHOR, TODAY, sample } from "./documents-sample.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { steppedAi } from "./e2e/turns.js";
import { freePort, openUi, type Ui } from "./e2e/ui.js";
import { FAST, GOOD, ORIGIN, bootstrapAdmin, makeApp } from "./harness.js";
import { VIDRIO } from "./html-ejemplos.js";
import { closeTestStores } from "./stores.js";

const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await sleep(500);
  await page.screenshot({ path: path.join(SHOTS, `linky-vista-previa-${name}.png`) });
}
async function until(what: string, cond: () => boolean | Promise<boolean>, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(100);
  }
  throw new Error(`Tiempo agotado esperando: ${what}`);
}

const meses = ["Ene", "Feb", "Mar", "Abr", "May", "Jun"];
const atendidas = [{ nombre: "Atendidas", valores: [212, 245, 230, 268, 290, 312] }];
/** Una hoja sin fechas: las capturas no muestran fechas. */
const hoja = (titulo: string) => ({ formato: "xlsx", titulo, hojas: [{ nombre: "Ventas", columnas: [{ titulo: "Región" }, { titulo: "Enero", formato: "moneda", decimales: 0 }, { titulo: "Febrero", formato: "moneda", decimales: 0 }, { titulo: "Marzo", formato: "moneda", decimales: 0 }], filas: [["Norte", 12_500_000, 13_200_000, 14_800_000], ["Sur", 9_800_000, 10_400_000, 12_100_000], ["Oriente", 7_600_000, 7_100_000, 6_900_000]], totales: true, graficas: [{ grafica: "columnas", titulo: "Ventas por región", categorias: "A", series: ["B", "C", "D"], ubicacion: "F2" }] }] });

describe("vista previa de los archivos en el chat", () => {
  it("lo que entrega la asistente y lo que adjunta la persona se ven en miniatura viva; clic abre el visor", async (ctx) => {
    if (!ui) ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const { ai, turns } = steppedAi();
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: ui!.dist, ai });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "ana@ejemplo.com", "Ana Prueba");
    await a.store.updateUser((await a.store.userByEmail("ana@ejemplo.com"))!.id, { onboarded: true });
    const c = await ui!.browser.newContext({ locale: "es-CO", viewport: { width: 1366, height: 900 } });
    cleanup.push(() => c.close());
    const page = await c.newPage();
    page.setDefaultTimeout(30_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("ana@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    const box = page.getByRole("textbox", { name: "Mensaje" });
    await box.waitFor();

    // ---- lo que adjunta la persona
    const who = { author: AUTHOR, today: TODAY };
    // Sin autor ni fecha: las capturas no muestran fechas.
    const build = async (spec: Record<string, unknown>) => (await buildDocument({ ...spec, autoria: false }, who)).bytes;
    const photo = Buffer.from(encodePng({ width: 320, height: 200, data: new Uint8ClampedArray(320 * 200 * 4).map((_, i) => (i % 4 === 3 ? 255 : i % 4 === 2 ? 200 : 90)) }));
    const uploads = [
      { name: "acta-comite.pdf", mimeType: "application/pdf", buffer: await build(sample("pdf")) },
      { name: "propuesta.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: await build(sample("docx")) },
      { name: "ventas.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await build(hoja("Ventas")) },
      { name: "inventario.csv", mimeType: "text/csv", buffer: Buffer.from("Bodega;Producto;Cantidad\nNorte;Tornillos;1200\nSur;Tuercas;860\nCentro;Arandelas;430\n") },
      { name: "resultados.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: await build(sample("pptx")) },
      { name: "tablero.html", mimeType: "text/html", buffer: Buffer.from(VIDRIO) },
      { name: "consulta.sql", mimeType: "text/plain", buffer: Buffer.from("SELECT bodega, SUM(cantidad) AS total\nFROM inventario\nGROUP BY bodega\nORDER BY total DESC;\n") },
      { name: "planta.png", mimeType: "image/png", buffer: photo },
    ];
    await page.locator('.composer input[type="file"]').setInputFiles(uploads);
    for (const u of uploads) await page.locator(".chip--done", { hasText: u.name.split(".")[0] }).waitFor({ timeout: 60_000 });
    // En el cuadro de escribir, el chip lleva su miniatura (la página web, su ícono: no vale un marco en 38 px).
    await until("las miniaturas de los chips", async () => (await page.locator(".composer .thumb--chip.is-ready").count()) >= 5);
    expect(await page.locator(".chip", { hasText: "tablero" }).locator(".thumb").count()).toBe(0);
    await shot(page, "chips");
    const base = turns.length;
    await box.fill("Revisa estos archivos, por favor");
    await page.getByRole("button", { name: "Enviar" }).click();
    await until("el turno del modelo", () => turns.length > base);
    turns[base].say("Los tengo a la vista.");
    turns[base].end();
    await page.getByText("Los tengo a la vista.").waitFor();
    const tiles = page.locator(".msg--user .att--doc");
    await until("las miniaturas de los adjuntos", async () => (await page.locator(".msg--user .att--doc .thumb.is-ready").count()) === 7);
    expect(await tiles.count()).toBe(7);
    expect(await page.locator(".msg--user .att--image img").count()).toBe(1);
    // Cada una dibuja lo suyo: la página del PDF, la del Word en su papel, la hoja, la lámina, la página web y las líneas.
    // Por su nombre (title): el texto de una miniatura puede nombrar a otro archivo.
    const tile = (n: string) => page.locator(`.msg--user .att--doc[title^="${n}."]`);
    expect(await tile("acta-comite").locator(".thumb canvas").count()).toBe(1);
    expect(await tile("propuesta").locator(".v-paper__host").evaluate((h) => h.shadowRoot!.querySelectorAll(".frame").length)).toBeGreaterThanOrEqual(1);
    expect(await tile("ventas").locator(".v-grid").count()).toBe(1);
    expect(await tile("inventario").locator(".v-grid").count()).toBe(1);
    expect(await tile("resultados").locator(".v-paper__host").evaluate((h) => h.shadowRoot!.querySelectorAll(".frame.done").length)).toBe(1);
    expect(await tile("consulta").locator(".v-text").innerText()).toContain("SELECT bodega");
    expect(await tile("tablero").locator("iframe").getAttribute("src")).toMatch(/\/page\/marco\?ligera=1$/);
    await shot(page, "adjuntos");

    // ---- lo que entrega la asistente
    async function deliver(tool: string, input: Record<string, unknown>) {
      const at = turns.length;
      await box.fill(`Hazme ${String(input.titulo ?? input.nombre)}`);
      await page.getByRole("button", { name: "Enviar" }).click();
      await until("el turno del modelo", () => turns.length > at);
      turns[at].call(tool, input);
      turns[at].end();
      await until("la respuesta final", () => turns.length > at + 1);
      turns[at + 1].say("Listo.");
      turns[at + 1].end();
      await until("la tarjeta", async () => (await page.locator(".doc-card").count()) > deliveredCount);
      deliveredCount++;
    }
    let deliveredCount = 0;
    await deliver("documento_crear", sample("docx", { autoria: false }));
    await deliver("documento_crear", sample("pdf", { titulo: "Informe en PDF", autoria: false }));
    await deliver("hoja_crear", hoja("Ventas por región"));
    await deliver("presentacion_crear", sample("pptx", { titulo: "Resultados del trimestre", autoria: false }));
    await deliver("diagrama_crear", { titulo: "Solicitudes por mes", clase: "barras", categorias: meses, series: atendidas });
    await deliver("documento_crear", { formato: "html", titulo: "Avance del semestre", tema: "vidrio", autoria: false, secciones: [{ titulo: "Solicitudes", bloques: [{ tipo: "grafica", grafica: "columnas", categorias: meses, series: atendidas, ejeY: "Solicitudes" }, { tipo: "parrafo", texto: "Junio cierra con el mejor mes del semestre." }] }] });
    await deliver("archivo_crear", { nombre: "resumen.py", contenido: "import csv\n\ntotal = 0\nwith open('ventas.csv') as f:\n    for fila in csv.DictReader(f):\n        total += float(fila['valor'])\nprint(total)\n" });
    const cards = page.locator(".doc-card");
    expect(await cards.count()).toBe(7);
    // La de imagen se ve tal cual; las demás, con su miniatura viva.
    expect(await cards.nth(4).locator(".doc-card__figure img").count()).toBe(1);
    // Cada una se arma al acercarse a la pantalla: se recorren de abajo hacia arriba.
    for (let i = 6; i >= 0; i--) {
      if (i === 4) continue;
      await cards.nth(i).scrollIntoViewIfNeeded();
      await cards.nth(i).locator(".doc-card__preview .thumb.is-ready").waitFor({ timeout: 60_000 });
    }
    const web = cards.nth(5);
    expect(await web.innerText()).toMatch(/Avance del semestre\.html\s+Página web/);
    const frameUrl = (await web.locator("iframe").getAttribute("src"))!;
    expect(frameUrl).toMatch(/\/page\/marco\?ligera=1$/);
    // Su marco es el aislado de siempre: sin origen, sin guiones y sin los desenfoques.
    const inner = page.frames().find((f) => f.url().endsWith("/page/vista?ligera=1") && f.parentFrame()?.url().includes(frameUrl.split("?")[0]));
    expect(inner).toBeTruthy();
    expect(await inner!.evaluate(() => ({ origin: window.origin, blur: getComputedStyle(document.body).backdropFilter }))).toMatchObject({ origin: "null" });
    for (const [i, name] of ["word", "pdf", "excel", "powerpoint", "imagen", "html", "codigo"].entries()) {
      await cards.nth(i).evaluate((e) => e.scrollIntoView({ block: "center" }));
      await shot(page, `tarjeta-${name}`);
    }
    // Todo el chat de un vistazo: la ventana alta y la página al 50 %.
    if (SHOTS) {
      await page.setViewportSize({ width: 1366, height: 3000 });
      await page.evaluate(() => ((document.documentElement.style as CSSStyleDeclaration & { zoom: string }).zoom = "0.5"));
      await page.evaluate(() => document.querySelector(".chat__scroll")!.scrollTo({ top: 0 }));
      await shot(page, "chat-completo");
      await page.evaluate(() => ((document.documentElement.style as CSSStyleDeclaration & { zoom: string }).zoom = ""));
      await page.setViewportSize({ width: 1366, height: 900 });
    }

    // Clic en la vista previa abre el visor con ese archivo.
    await cards.nth(3).locator(".doc-card__preview").click();
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    await viewer.waitFor();
    expect(await viewer.locator(".viewer__name").innerText()).toBe("Resultados del trimestre.pptx");
    await page.keyboard.press("Escape");
    await page.locator(".overlay").waitFor({ state: "detached" });

    // La página de vidrio en el visor, de verdad (con sus desenfoques), abre y se ve.
    await web.locator(".doc-card__preview").click();
    await viewer.locator(".v-web__stage.is-shown").waitFor();
    await shot(page, "visor-vidrio");
    await page.keyboard.press("Escape");
    await page.locator(".overlay").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  }, 300_000);

  it("se arman al acercarse a la pantalla: las de arriba no se dibujan hasta que se suben", async (ctx) => {
    if (!ui) ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const { ai, turns } = steppedAi();
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: ui!.dist, ai });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "ana@ejemplo.com", "Ana Prueba");
    await a.store.updateUser((await a.store.userByEmail("ana@ejemplo.com"))!.id, { onboarded: true });
    const c = await ui!.browser.newContext({ locale: "es-CO", viewport: { width: 1280, height: 720 } });
    cleanup.push(() => c.close());
    const page = await c.newPage();
    page.setDefaultTimeout(30_000);
    await page.goto(origin);
    await page.getByLabel("Correo").fill("ana@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    const box = page.getByRole("textbox", { name: "Mensaje" });
    await box.waitFor();
    // Ocho informes en PDF, uno por respuesta: la pantalla muestra los últimos.
    for (let i = 1; i <= 8; i++) {
      const at = turns.length;
      await box.fill(`Informe ${i}`);
      await page.getByRole("button", { name: "Enviar" }).click();
      await until("el turno del modelo", () => turns.length > at);
      turns[at].call("documento_crear", sample("pdf", { titulo: `Informe ${i}` }));
      turns[at].end();
      await until("la respuesta final", () => turns.length > at + 1);
      turns[at + 1].say(`Listo el ${i}.`);
      turns[at + 1].end();
      await page.getByText(`Listo el ${i}.`).waitFor();
    }
    // Al volver a abrir el chat, solo se dibujan las que quedan cerca de la pantalla (abajo): la primera, ni las que pasan de largo
    // mientras el chat baja hasta el final.
    await page.reload();
    const cards = page.locator(".doc-card");
    await cards.nth(7).waitFor();
    await until("la última vista previa", async () => (await cards.last().locator(".thumb.is-ready").count()) === 1);
    await sleep(800);
    // La primera quedó lejos de la pantalla: no se dibujó.
    expect(await cards.first().locator(".thumb__live").count()).toBe(0);
    await cards.first().scrollIntoViewIfNeeded();
    await until("la primera, al subir", async () => (await cards.first().locator(".thumb.is-ready").count()) === 1);
  }, 300_000);
});
