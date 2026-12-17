/**
 * Documentos desde la interfaz compilada, en un Chrome o Edge sin ventana y con el servidor real: la persona pide un Word,
 * un Excel, una presentación y un PDF; el chat muestra la tarjeta de cada uno (nombre, tamaño, Ver y Descargar), el visor
 * muestra la tabla y las gráficas, descargar entrega el archivo y pedir una corrección crea otra versión sin perder la
 * anterior. El modelo es simulado y los datos, ficticios. Sin Chrome ni Edge se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas (linky-docs-17-*.png).
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser as Chromium, Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FAST, GOOD, ORIGIN, bootstrapAdmin, makeApp } from "./harness.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { steppedAi } from "./e2e/turns.js";
import { closeTestStores } from "./stores.js";
import { SAMPLES } from "./diagramas-ejemplos.js";
import { sample } from "./documents-sample.js";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;
let skipReason = "";

function newest(dir: string): number {
  return readdirSync(dir).reduce((m, n) => {
    const p = path.join(dir, n);
    const s = statSync(p);
    return Math.max(m, s.isDirectory() ? newest(p) : s.mtimeMs);
  }, 0);
}

/** La interfaz compilada: web/dist si está al día con el código de la interfaz; si no, se compila en un temporal. */
async function compiledUi(): Promise<string> {
  const own = path.join(WEB, "dist");
  const sources = Math.max(newest(path.join(WEB, "client", "src")), newest(path.join(WEB, "shared")), statSync(path.join(WEB, "client", "index.html")).mtimeMs);
  if (existsSync(path.join(own, "index.html")) && statSync(path.join(own, "index.html")).mtimeMs > sources) return own;
  builtDir = await mkdtemp(path.join(tmpdir(), "linky-ui-"));
  const { build } = await import("vite");
  await build({ configFile: path.join(WEB, "vite.config.ts"), logLevel: "warn", build: { outDir: builtDir, emptyOutDir: true } });
  return builtDir;
}

beforeAll(async () => {
  let pw: typeof import("playwright-core");
  try {
    pw = await import("playwright-core");
  } catch {
    skipReason = "playwright-core no está instalado";
    return;
  }
  for (const channel of ["chrome", "msedge"]) {
    try {
      browser = await pw.chromium.launch({ channel, headless: true });
      break;
    } catch {
      browser = null;
    }
  }
  if (!browser) {
    skipReason = "no hay Chrome ni Edge en este equipo";
    return;
  }
  dist = await compiledUi();
}, 300_000);

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});

afterAll(async () => {
  await browser?.close();
  if (builtDir) await rm(builtDir, { recursive: true, force: true });
}, 120_000);

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function until(what: string, cond: () => boolean | Promise<boolean>, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(100);
  }
  throw new Error(`Tiempo agotado esperando: ${what}`);
}

async function shot(page: Page, name: string, o: { full?: boolean } = {}) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await sleep(800); // la animación del visor termina antes de la captura
  await page.screenshot({ path: path.join(SHOTS, `linky-docs-17-${name}.png`), fullPage: o.full ?? false });
}

/** La vista desde el contenido del documento: si el visor abre primero el archivo real, está a un clic en «Contenido». */
async function content(viewer: Locator, selector: string) {
  const tab = viewer.getByRole("button", { name: "Contenido" }).or(viewer.getByRole("tab", { name: "Contenido" }));
  await tab.or(viewer.locator(selector)).first().waitFor();
  if (await tab.count()) await tab.first().click();
  await viewer.locator(selector).first().waitFor();
}

describe("documentos desde la interfaz (navegador sin ventana)", () => {
  it("tarjeta en el chat con Ver y Descargar, vista previa con tabla y gráficas, descarga y nueva versión al corregir", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Documentos en la interfaz: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const { ai, turns } = steppedAi();
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: dist, ai });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "jonathan@ejemplo.com", "Jonathan Contreras");
    const me = (await a.store.userByEmail("jonathan@ejemplo.com"))!;
    await a.store.updateUser(me.id, { onboarded: true });

    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1366, height: 860 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const pageErrors: string[] = [];
    const blocked: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    // La política de contenido no deja pasar estilos ni scripts en línea: cualquier violación es un fallo.
    page.on("console", (m) => /Content Security Policy|Refused to/.test(m.text()) && blocked.push(m.text()));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("jonathan@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    const box = page.getByRole("textbox", { name: "Mensaje" });
    await box.waitFor();

    /** La persona pide algo; el modelo simulado arma el documento (o solo responde) y cierra con `closing`. */
    async function ask(text: string, spec: unknown, closing: string, tool = "documento_crear") {
      const base = turns.length;
      await box.fill(text);
      await page.getByRole("button", { name: "Enviar" }).click();
      await until("el turno del modelo", () => turns.length > base);
      turns[base].say("Lo armo. ");
      turns[base].call(tool, spec);
      turns[base].end();
      await until("la respuesta final", () => turns.length > base + 1);
      turns[base + 1].say(closing);
      turns[base + 1].end();
      await page.getByText(closing).waitFor();
    }

    // Word con tabla y gráficas
    await ask("Hazme un informe de ventas del trimestre en Word con una tabla y gráficas", sample("docx"), "Listo: el informe tiene el resumen, la tabla y las gráficas.");
    const cards = page.locator(".doc-card");
    await cards.first().waitFor();
    expect(await cards.count()).toBe(1);
    const card = cards.first();
    expect(await card.innerText()).toMatch(/Informe de ventas del primer trimestre\.docx\s+Word · \d páginas · \d+(,\d)? KB/);
    expect(await card.innerText()).not.toContain("Versión");
    const download = card.getByRole("link", { name: "Descargar" });
    const href = (await download.getAttribute("href"))!;
    expect(href).toMatch(/^\/api\/files\/[0-9a-f-]{36}\?download=1$/);
    await card.scrollIntoViewIfNeeded();
    await shot(page, "tarjeta-en-el-chat");

    // Descargar entrega el archivo tal cual y se abre como Word.
    const file = await context.request.get(`${origin}${href}`);
    expect(file.status()).toBe(200);
    expect(file.headers()["content-disposition"]).toContain("attachment");
    expect(file.headers()["content-disposition"]).toContain(encodeURIComponent("Informe de ventas del primer trimestre.docx"));
    const bytes = await file.body();
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    const mammoth = await import("mammoth");
    expect((await mammoth.extractRawText({ buffer: bytes })).value).toContain("Norte lidera con 38 %");

    // Ver: el visor muestra el documento con su tabla y sus cinco gráficas (SVG, con texto alternativo).
    await card.getByRole("button", { name: "Ver" }).click();
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    await content(viewer, ".dv-page");
    expect(await viewer.locator(".dv-page h1").innerText()).toBe("Informe de ventas del primer trimestre");
    expect(await viewer.locator(".dv-table table").first().innerText()).toContain("$12.500.000");
    expect(await viewer.locator(".dv-chart svg[role=img]").count()).toBe(5);
    expect(await viewer.locator(".dv-chart svg").first().getAttribute("aria-label")).toMatch(/^Gráfica de columnas: Ventas por región y mes\./);
    await shot(page, "vista-previa-documento");
    await viewer.locator(".dv-table").first().scrollIntoViewIfNeeded();
    await viewer.locator(".dv-table table").first().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await sleep(150);
    await shot(page, "vista-previa-tabla-y-grafica");
    await viewer.locator(".dv-chart").first().evaluate((el) => el.scrollIntoView({ block: "center" }));
    await sleep(150);
    await shot(page, "vista-previa-grafica");
    await page.keyboard.press("Escape");

    // Corregir: solo lo que cambia. Otra tarjeta, «Versión 2», con lo que cambió; la primera sigue ahí.
    await ask("No, una dona, y el subtítulo «Corregido»", { cambios: [{ accion: "poner", en: "s1.b6", valores: { grafica: "dona", series: [{ nombre: "Marzo", valores: [14.8, 12.1, 6.9, 9.4] }], colores: ["verde", "gris", "verde claro", "gris oscuro"] } }], subtitulo: "Corregido" }, "Listo: quedó como dona, con el subtítulo corregido.", "documento_cambiar");
    await page.locator(".doc-card").nth(1).waitFor();
    expect(await cards.count()).toBe(2);
    expect(await cards.nth(1).innerText()).toMatch(/Informe de ventas del primer trimestre v2\.docx\s+Word · \d páginas · [\d,]+ KB · Versión 2/);
    expect(await cards.nth(1).getByRole("list", { name: "Qué cambió" }).innerText()).toContain("Gráfica «Ventas por región y mes»: tipo, de columnas a dona");
    await cards.nth(1).scrollIntoViewIfNeeded();
    await shot(page, "tarjetas-dos-versiones");
    await cards.nth(0).getByRole("button", { name: "Ver" }).click();
    await content(viewer, ".dv-page");
    expect(await viewer.locator(".dv-page .dv-sub").first().innerText()).toBe("Resultados por región y producto");
    await page.keyboard.press("Escape");
    await cards.nth(1).getByRole("button", { name: "Ver" }).click();
    await content(viewer, ".dv-page");
    expect(await viewer.locator(".dv-page .dv-sub").first().innerText()).toBe("Corregido");
    expect(await viewer.locator(".dv-chart svg").first().getAttribute("aria-label")).toMatch(/^Gráfica de dona: Ventas por región y mes\./);
    await viewer.locator(".dv-chart").first().evaluate((el) => el.scrollIntoView({ block: "center" }));
    await sleep(150);
    await shot(page, "dona-en-la-version-2");
    await page.keyboard.press("Escape");

    // Excel: hojas con fórmulas ya calculadas y la gráfica de la hoja.
    await ask("Ahora la tabla en Excel con totales", sample("xlsx"), "Listo: el libro tiene la hoja Ventas.");
    await cards.nth(2).waitFor();
    expect(await cards.nth(2).innerText()).toMatch(/Informe de ventas del primer trimestre\.xlsx\s+Excel/);
    await cards.nth(2).getByRole("button", { name: "Ver" }).click();
    await content(viewer, ".dv-sheet > .dv-table table");
    expect(await viewer.locator(".dv-sheet > .dv-table table").innerText()).toContain("$60.600.000");
    expect(await viewer.locator(".dv-sheet > .dv-table table").innerText()).toContain("=cmd|' /C calc'!A0");
    expect(await viewer.locator(".dv-sheet svg[role=img]").count()).toBe(1);
    await shot(page, "excel-vista-previa");
    await page.keyboard.press("Escape");

    // PowerPoint: diapositivas.
    await ask("Y una presentación", sample("pptx"), "Listo: la presentación tiene tres diapositivas y la portada.");
    await cards.nth(3).waitFor();
    await cards.nth(3).getByRole("button", { name: "Ver" }).click();
    await content(viewer, ".dx-slide");
    expect(await viewer.locator(".dx-slide").count()).toBe(4);
    expect(await viewer.locator(".dx-slide").nth(1).locator("h2").innerText()).toBe("Resultados del trimestre");
    await shot(page, "powerpoint-vista-previa");
    await page.keyboard.press("Escape");

    // PDF: el visor de siempre lo muestra con sus gráficas vectoriales.
    await ask("Y el informe en PDF", sample("pdf"), "Listo: el PDF.");
    await cards.nth(4).waitFor();
    expect(await cards.nth(4).innerText()).toMatch(/\.pdf\s+PDF/);
    await cards.nth(4).getByRole("button", { name: "Ver" }).click();
    await viewer.locator(".v-pdf__page canvas").first().waitFor();
    await until("las primeras páginas del PDF", async () => (await viewer.locator(".v-pdf__page canvas").evaluateAll((c) => c.slice(0, 2).every((x) => (x as HTMLCanvasElement).width > 300))) === true);
    await sleep(1500);
    await shot(page, "pdf-vista-previa");
    await page.keyboard.press("Escape");

    // Un diagrama se ve en el propio chat, se amplía y se descarga como PNG, SVG o PDF.
    await ask("Hazme un diagrama de flujo de la aprobación", { ...SAMPLES.flujo, grupos: undefined, titulo: "Aprobación de solicitudes" }, "Listo: el diagrama tiene diez nodos.", "diagrama_crear");
    await cards.nth(5).waitFor();
    const picture = cards.nth(5).locator(".doc-card__figure img");
    await until("el diagrama en el chat", () => picture.evaluate((el) => (el as HTMLImageElement).naturalWidth > 400));
    await cards.nth(5).scrollIntoViewIfNeeded();
    await shot(page, "diagrama-en-el-chat");
    for (const [f, type] of [["PNG", "image/png"], ["SVG", "image/svg+xml"], ["PDF", "application/pdf"]]) {
      const link = (await cards.nth(5).getByRole("link", { name: `Descargar como ${f}` }).getAttribute("href"))!;
      const got = await context.request.get(`${origin}${link}`);
      expect(got.status(), f).toBe(200);
      expect(got.headers()["content-type"], f).toContain(type);
      expect(got.headers()["content-disposition"], f).toContain("attachment");
    }
    await cards.nth(5).getByRole("button", { name: /más grande/ }).click();
    await viewer.locator("img").first().waitFor();
    await page.keyboard.press("Escape");

    // La persona sube su contrato y dibuja su firma: las dos van en el mensaje y el contrato sale firmado, con su diseño.
    const upload = async (act: () => Promise<unknown>) => {
      const [r] = await Promise.all([page.waitForResponse((x) => x.url().endsWith("/api/files") && x.request().method() === "POST"), act()]);
      expect(r.status()).toBe(200);
      return ((await r.json()) as { id: string }).id;
    };
    const contract = await upload(() => page.locator('.composer input[type="file"]').setInputFiles(fileURLToPath(new URL("./fixtures/ajenos/contrato.docx", import.meta.url))));
    await page.getByRole("button", { name: "Dibujar mi firma" }).click();
    const pad = page.getByRole("dialog", { name: "Dibujar mi firma" });
    await pad.waitFor();
    expect(await pad.getByRole("button", { name: "Adjuntar" }).isDisabled()).toBe(true);
    const draw = async (pg: Page, dialog: Locator) => {
      await sleep(400); // la animación de entrada mueve el recuadro
      const b = (await dialog.locator("canvas").boundingBox())!;
      await pg.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.6);
      await pg.mouse.down();
      for (let i = 1; i <= 24; i++) await pg.mouse.move(b.x + b.width * (0.2 + i * 0.025), b.y + b.height * (0.55 - Math.sin(i / 1.6) * 0.28 * (1 - i / 34)));
      await pg.mouse.up();
    };
    await draw(page, pad);
    await shot(page, "dibujar-firma");
    await pad.getByRole("button", { name: "Deshacer" }).click();
    expect(await pad.getByRole("button", { name: "Adjuntar" }).isDisabled()).toBe(true);
    await draw(page, pad);
    const signature = await upload(() => pad.getByRole("button", { name: "Adjuntar" }).click());
    await page.locator(".chip", { hasText: "mi-firma" }).waitFor();
    await ask("Fírmalo con mi firma, encima de la línea", { id: contract, cambios: [{ accion: "agregar", en: "______________________", antes: true, valores: { tipo: "firma", firma: signature } }] }, "Firmado.", "documento_cambiar");
    const signed = page.locator(".doc-card").last();
    expect(await signed.innerText()).toMatch(/contrato v2\.docx[\s\S]*Versión 2/);
    expect(await signed.innerText()).toContain("Firma: se agregó");
    await signed.scrollIntoViewIfNeeded();
    await shot(page, "contrato-firmado");
    // Se ve como archivo real, con su encabezado y la firma dibujada; la versión anterior, sin ella.
    const paper = viewer.locator(".v-paper__host");
    const seen = () => paper.evaluate((h) => ({ text: h.shadowRoot!.textContent ?? "", images: [...h.shadowRoot!.querySelectorAll("img, image")].length }));
    await signed.getByRole("button", { name: "Ver" }).click();
    await expect.poll(async () => (await seen()).text, { timeout: 30_000 }).toContain("Contrato de servicios");
    await expect.poll(async () => (await seen()).images).toBeGreaterThanOrEqual(2);
    expect((await seen()).text).toContain("Empresa de Ejemplo S. A. S.");
    expect(await viewer.getByRole("button", { name: "Contenido" }).count()).toBe(0);
    await shot(page, "visor-contrato-firmado");
    await viewer.getByRole("combobox", { name: "Versión" }).click();
    await page.getByRole("option", { name: /Versión 1/ }).click();
    await expect.poll(async () => viewer.locator(".viewer__name").innerText()).toBe("contrato.docx");
    await expect.poll(async () => (await seen().catch(() => ({ text: "", images: -1 }))).images, { timeout: 30_000 }).toBe(1);
    await page.keyboard.press("Escape");

    // Un PDF con la firma encima de la línea: el visor lo pinta como es.
    await ask("Pásalo a PDF", { id: contract, formato: "pdf" }, "En PDF.", "documento_cambiar");
    await ask("Ponle un sello y mi firma", { pasos: [{ accion: "poner", tipo: "sello", texto: "COPIA" }, { accion: "poner", tipo: "firma", firma: signature, sobre: "Ana Prueba" }] }, "Sellado y firmado.", "pdf_cambiar");
    const sealed = page.locator(".doc-card").last();
    expect(await sealed.innerText()).toMatch(/contrato v2\.pdf[\s\S]*Se puso el sello «COPIA»[\s\S]*Se puso «mi-firma\.png» en la página 1/);
    await sealed.getByRole("button", { name: "Ver" }).click();
    await viewer.locator(".v-pdf__page.is-drawn").first().waitFor();
    await expect.poll(() => viewer.locator(".v-pdf__page").first().innerText()).toContain("COPIA");
    await shot(page, "visor-pdf-firmado");
    await page.keyboard.press("Escape");

    // Un Markdown no tiene vista de contenido: se ve el archivo, nunca un panel vacío.
    await ask("Déjame una nota en Markdown", { formato: "md", titulo: "Nota breve", secciones: [{ titulo: "Acuerdos", bloques: [{ tipo: "parrafo", texto: "Quedamos en revisar el contrato." }] }] }, "Nota lista.");
    await page.locator(".doc-card").last().getByRole("button", { name: "Ver" }).click();
    await expect.poll(() => viewer.locator(".viewer__body").innerText()).toContain("Quedamos en revisar el contrato.");
    await page.keyboard.press("Escape");

    // En un teléfono la tarjeta cabe y la vista previa no desborda.
    const phone = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 390, height: 800 } });
    cleanup.push(() => phone.close());
    const p2 = await phone.newPage();
    p2.setDefaultTimeout(30_000);
    await p2.goto(origin);
    await p2.getByLabel("Correo").fill("jonathan@ejemplo.com");
    await p2.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await p2.getByRole("button", { name: "Entrar" }).click();
    await p2.getByRole("textbox", { name: "Mensaje" }).waitFor();
    await p2.getByRole("button", { name: "Abrir barra lateral" }).first().click().catch(() => undefined);
    await p2.getByRole("button", { name: /Hazme un informe/ }).first().click();
    await p2.locator(".doc-card").first().waitFor();
    expect(await p2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await p2.locator(".doc-card").first().getByRole("button", { name: "Ver" }).click();
    await content(p2.getByRole("dialog", { name: "Visor de archivos" }), ".dv-page");
    await shot(p2, "telefono-vista-previa");
    await p2.keyboard.press("Escape");
    await p2.getByRole("button", { name: "Dibujar mi firma" }).click();
    const small = p2.getByRole("dialog", { name: "Dibujar mi firma" });
    await draw(p2, small);
    expect(await p2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await shot(p2, "telefono-dibujar-firma");

    expect(pageErrors).toEqual([]);
    expect(blocked).toEqual([]);
  }, 300_000);
});
