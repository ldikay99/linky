/**
 * El visor desde la interfaz compilada, en un navegador sin ventana y con el servidor real: Word por páginas, Excel por hojas,
 * PowerPoint por láminas, PDF y correo; zoom, búsqueda, teclado, pasar por los archivos de la conversación, versiones de un
 * documento de Linky, su contenido cuando el archivo falla, y un celular. Con la política de seguridad de siempre: nada se
 * ejecuta ni se pide afuera. Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import type { Attachment, FileKind, UiMessage } from "../shared/protocol.js";
import { buildDocument } from "../server/documents/build.js";
import { createFiles } from "../server/files/files.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { sample } from "./documents-sample.js";
import { workbook } from "./hojas-libro.js";
import { closeTestStores } from "./stores.js";
import * as fx from "./archivos-fixtures.js";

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

const AUTHOR = { author: "Jonathan Contreras", today: "2026-12-16" };
const MAIL = [
  "From: Operaciones <operaciones@ejemplo.com>",
  "To: Jonathan Contreras <jonathan.contreras@ejemplo.com>",
  "Subject: =?utf-8?Q?Revisi=C3=B3n_del_tablero?=",
  "Date: Wed, 16 Dec 2026 10:00:00 -0500",
  'Content-Type: text/html; charset="utf-8"',
  "",
  '<h3 style="color:#1f3a5f">Hola, Jonathan</h3><p>Este es el <b>avance</b> de la revisión.</p><script>document.title="malo"</script><img src="https://ejemplo.com/pixel.png" onerror="document.title=\'malo\'"><a href="javascript:void(0)">código</a> <a href="https://ejemplo.com/tablero">tablero</a>',
].join("\r\n");

/** Una persona con una conversación que ya tiene archivos. */
async function scene() {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist });
  await a.app.listen({ host: "127.0.0.1", port });
  cleanup.push(() => a.app.close());
  const admin = await bootstrapAdmin(a);
  const { user } = await addMember(a, admin, "jonathan.contreras@ejemplo.com", "Jonathan Contreras");
  await a.store.updateUser(user.id, { onboarded: true });
  const files = createFiles(a.t.dir, a.t.keys, a.store);
  const chat = await a.store.createConversation(user.id, "Archivos del trimestre");
  const att = (r: { id: string; name: string; mediaType: string; kind: string; size: number }): Attachment => ({ id: r.id, name: r.name, mediaType: r.mediaType, kind: r.kind as FileKind, size: r.size });

  const sedes = ["Norte", "Centro", "Sur", "Occidente", "Bogotá"];
  const sheet = workbook([
    { name: "Ventas", widths: [13, 14, 13, 11, 13], rows: [["Código", "Sede", "Fecha", "Unidades", "Valor"], ...Array.from({ length: 6000 }, (_, i) => [`V-${String(i + 1).padStart(5, "0")}`, sedes[(i * 7) % 5], { d: 46_023 + (i % 365) }, 1 + ((i * 37) % 90), 1000 + ((i * 7919) % 250_000)])] },
    { name: "Metas", rows: [["Sede", "Meta"], ...sedes.map((s, i) => [s, { p: 0.5 + i / 10 }])] },
  ]);
  const mine: Attachment[] = [];
  for (const [name, bytes] of [["ventas-2026.xlsx", sheet], ["revision-tablero.eml", Buffer.from(MAIL)], ["acta.docx", fx.docx(Array.from({ length: 260 }, (_, i) => `Punto ${i + 1}: se revisó el avance de la sede y quedó un responsable para el siguiente corte.`))], ["registro.txt", Buffer.from(Array.from({ length: 9000 }, (_, i) => `línea ${i + 1}${i === 8200 ? " con la palabra Cóndor" : ""}`).join("\n"))]] as Array<[string, Buffer]>) mine.push(att(await files.save(user.id, name, bytes)));
  await a.store.linkFiles(user.id, chat, mine.map((m) => m.id));

  // Un documento de Linky con dos versiones, y los demás formatos.
  const parts: NonNullable<UiMessage["parts"]> = [];
  let from: { fileId: string; rootId: string } | null = null;
  const build = async (format: "docx" | "pptx" | "pdf", extra: Record<string, unknown> = {}, changes: string[] = []) => {
    const b = await buildDocument(sample(format, extra), AUTHOR);
    const { row, version } = await files.saveGenerated(user.id, chat, "Informe de ventas", format, b.files[0].bytes, { from: from as never, body: { v: 1, spec: b.spec, autor: b.ir.autor, fecha: b.ir.fecha, formato: b.format, cambios: changes, ...(b.measure ? { medida: b.measure } : {}) } });
    parts.push({ type: "file", file: att(row), format, version, ...(changes.length ? { changes } : {}) } as (typeof parts)[number]);
    return row;
  };
  const first = await build("docx");
  from = { fileId: first.id, rootId: first.id };
  await build("docx", { subtitulo: "Corregido con las cifras de marzo" }, ["Subtítulo: ahora «Corregido con las cifras de marzo»"]);
  from = null;
  await build("pptx");
  await build("pdf");
  const transcript: UiMessage[] = [
    { id: randomUUID(), role: "user", createdAt: Date.now() - 60_000, text: "Estos son los archivos del trimestre. Hazme el informe.", attachments: mine },
    { id: randomUUID(), role: "assistant", createdAt: Date.now(), parts: [{ type: "text", text: "Listo: aquí están el informe, la presentación y el PDF." }, ...parts] },
  ];
  await a.store.saveConversation(user.id, chat, { transcript, history: { messages: [], previews: {} } });

  const problems: string[] = [];
  async function enter(viewport: { width: number; height: number }, phone = false): Promise<Page> {
    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport, hasTouch: phone, isMobile: phone });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => /Content Security Policy|Refused to/.test(m.text()) && problems.push(m.text()));
    page.on("request", (r) => !r.url().startsWith(origin) && !/^(blob|data):/.test(r.url()) && problems.push(`pidió ${r.url()}`));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("jonathan.contreras@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    if (phone) await page.getByRole("button", { name: "Abrir barra lateral" }).first().click().catch(() => undefined);
    await page.getByRole("button", { name: /Archivos del trimestre/ }).first().click();
    await page.locator(".doc-card").first().waitFor();
    return page;
  }
  return { a, files, user, enter, problems };
}

describe("visor de archivos (navegador sin ventana)", () => {
  it("cada archivo como en su programa, con búsqueda, zoom, teclado, versiones y celular", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Visor en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const s = await scene();
    const page = await s.enter({ width: 1366, height: 900 });
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    const name = viewer.locator(".viewer__name");
    const count = viewer.locator(".viewer__count");
    const open = (file: string) => page.locator(".msg--user .att", { hasText: file }).click();
    const search = async (text: string) => {
      await page.keyboard.press("Control+f");
      await viewer.getByRole("searchbox", { name: "Buscar en el archivo" }).fill(text);
    };

    // ---- Excel: la hoja con sus formatos, solo lo que se ve, y la búsqueda en todas las filas.
    await open("ventas-2026.xlsx");
    await viewer.getByRole("cell", { name: "V-00001", exact: true }).waitFor();
    expect(await viewer.getByRole("cell", { name: "1/01/2026" }).count()).toBeGreaterThan(0);
    expect(await viewer.getByRole("row").count()).toBeLessThan(120);
    await viewer.locator('[role="table"][aria-rowcount="6001"]').waitFor();
    await shot(page, "linky-visor-17-excel");
    await search("V-05990");
    await viewer.getByRole("cell", { name: "V-05990", exact: true }).waitFor();
    await expect.poll(() => count.innerText()).toBe("1 de 1");
    await page.keyboard.press("Escape");
    expect(await viewer.isVisible()).toBe(true); // Escape cierra primero la búsqueda
    await viewer.locator(".v-grid__scroll").focus();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await viewer.locator(".v-grid__bar").innerText()).split("\n")).toEqual(["B2", "Norte"]);
    await viewer.getByRole("tab", { name: "Metas" }).click();
    await viewer.getByRole("cell", { name: "50,00%" }).waitFor();

    // ---- Flechas: todos los archivos de la conversación, también los que armó Linky.
    expect(await viewer.locator(".viewer__sub").innerText()).toContain("1 de 8");
    await viewer.getByRole("button", { name: "Archivo siguiente" }).click();
    await viewer.getByRole("heading", { name: "Revisión del tablero" }).waitFor();
    await viewer.getByText("Hola, Jonathan").waitFor();
    await viewer.locator(".viewer__note", { hasText: "en internet y no se carga" }).waitFor();
    expect(await viewer.getByRole("link", { name: "tablero", exact: true }).getAttribute("href")).toBe("https://ejemplo.com/tablero");
    expect(await viewer.locator("a", { hasText: "código" }).getAttribute("href")).toBeNull();
    expect(await page.title()).not.toBe("malo");
    await shot(page, "linky-visor-17-correo");

    // ---- Word: páginas de verdad, ir a una, buscar y acercar sin cambiar el reparto.
    await page.keyboard.press("ArrowRight");
    await viewer.getByRole("group", { name: "Página 1", exact: true }).waitFor();
    expect(await name.innerText()).toBe("acta.docx");
    const box = viewer.getByRole("textbox", { name: /Página actual/ });
    await page.waitForFunction(() => !/…/.test(document.querySelector(".viewer__pages")?.textContent ?? "…"));
    const pages = Number(/de (\d+)/.exec(await viewer.locator(".viewer__pages").innerText())![1]);
    expect(pages).toBeGreaterThanOrEqual(5);
    // Todo el texto está, en orden, y ninguna página se pasa de su margen.
    const laid = await viewer.locator(".v-paper__host").evaluate((host) => {
      const root = host.shadowRoot!;
      const all = [...root.querySelectorAll<HTMLElement>(".frame")];
      return { text: all.map((f) => f.textContent).join(" "), over: all.filter((f) => { const b = f.querySelector(".box")!.getBoundingClientRect(); return [...f.querySelectorAll(".flow > *")].some((p) => p.getBoundingClientRect().bottom > b.bottom + 3); }).length };
    });
    expect([...laid.text.matchAll(/Punto (\d+):/g)].map((m) => Number(m[1]))).toEqual(Array.from({ length: 260 }, (_, i) => i + 1));
    expect(laid.over).toBe(0);
    await box.fill("3");
    await box.press("Enter");
    await page.waitForFunction(() => (document.querySelector(".viewer__page input") as HTMLInputElement).value === "3");
    await search("PUNTO 200");
    await page.waitForFunction(() => document.querySelector(".viewer__count")?.textContent === "1 de 1");
    await page.keyboard.press("Escape");
    await viewer.getByRole("button", { name: "Ajustar al ancho" }).click();
    await expect.poll(async () => Number.parseInt(await viewer.locator(".viewer__pct").innerText())).toBeGreaterThan(110);
    expect(Number(/de (\d+)/.exec(await viewer.locator(".viewer__pages").innerText())![1])).toBe(pages);
    await page.keyboard.press("0");

    // ---- Texto largo: por tramos, y la búsqueda llega a una línea lejana sin tildes.
    await page.keyboard.press("ArrowRight");
    await viewer.getByText("línea 1", { exact: true }).waitFor();
    await viewer.locator('[data-line="8999"]').waitFor({ state: "attached" });
    await search("condor");
    await page.waitForFunction(() => document.querySelector(".viewer__count")?.textContent === "1 de 1");
    await viewer.getByText("con la palabra Cóndor").waitFor();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "hidden" });

    // ---- Lo que armó Linky: el archivo real por páginas, su contenido a un clic y sus versiones.
    const cards = page.locator(".doc-card");
    await cards.nth(1).getByRole("button", { name: "Ver" }).click();
    await viewer.getByRole("group", { name: "Página 2", exact: true }).waitFor();
    await expect.poll(() => viewer.locator(".v-paper__host").evaluate((h) => h.shadowRoot!.textContent)).toContain("Corregido con las cifras de marzo");
    await expect.poll(() => viewer.getByRole("img", { name: /^Gráfica de / }).count()).toBeGreaterThan(3);
    await box.fill("2");
    await box.press("Enter");
    await shot(page, "linky-visor-17-word");
    await viewer.getByRole("button", { name: "Contenido" }).click();
    await viewer.locator(".dv-page").waitFor();
    await search("Norte lidera");
    await page.waitForFunction(() => /^1 de \d/.test(document.querySelector(".viewer__count")?.textContent ?? ""));
    await page.keyboard.press("Escape");
    await viewer.getByRole("combobox", { name: "Versión" }).click();
    await page.getByRole("option", { name: /Versión 1/ }).click();
    await viewer.getByRole("group", { name: "Página 2", exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector(".v-paper__host")?.shadowRoot?.textContent?.includes("Corregido"));
    expect(await viewer.getByRole("link", { name: /^Descargar Informe de ventas\.docx/ }).getAttribute("href")).toContain("download=1");
    await page.keyboard.press("Escape");

    await cards.nth(2).getByRole("button", { name: "Ver" }).click();
    await viewer.getByRole("group", { name: "Lámina 2: Resultados del trimestre" }).waitFor();
    await viewer.getByRole("group", { name: "Lámina 2: Resultados del trimestre" }).scrollIntoViewIfNeeded();
    await shot(page, "linky-visor-17-powerpoint");
    await page.keyboard.press("ArrowRight");
    await viewer.locator(".v-pdf__page.is-drawn").first().waitFor();
    await search("trimestre");
    await page.waitForFunction(() => /^1 de \d+/.test(document.querySelector(".viewer__count")?.textContent ?? ""));
    await shot(page, "linky-visor-17-pdf-buscar");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // ---- En un celular: cabe, se lee y Descargar sigue a la vista.
    const p2 = await s.enter({ width: 390, height: 800 }, true);
    const v2 = p2.getByRole("dialog", { name: "Visor de archivos" });
    await p2.locator(".doc-card").first().getByRole("button", { name: "Ver" }).click();
    await v2.getByRole("group", { name: "Página 2", exact: true }).waitFor();
    expect(await p2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const down = (await v2.getByRole("link", { name: /^Descargar/ }).boundingBox())!;
    expect(down.x + down.width).toBeLessThanOrEqual(390);
    expect(down.height).toBeGreaterThanOrEqual(28);
    await shot(p2, "linky-visor-17-celular-word");
    await p2.keyboard.press("Escape");
    await p2.locator(".msg--user .att", { hasText: "ventas-2026.xlsx" }).click();
    await v2.getByRole("cell", { name: "V-00001", exact: true }).waitFor();
    await shot(p2, "linky-visor-17-celular-excel");

    expect(s.problems).toEqual([]);
  }, 500_000);

  it("si el archivo de Linky no se puede mostrar, se ve su contenido; si lo subió la persona, se dice y se ofrece descargar", async (ctx) => {
    if (!ui) ctx.skip();
    const s = await scene();
    const page = await s.enter({ width: 1280, height: 860 });
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    const none = JSON.stringify({ kind: "none", reason: "Este archivo es muy pesado para mostrarlo aquí. Puedes descargarlo." });
    await page.route("**/api/files/*/view/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: none }));
    await page.locator(".doc-card").first().getByRole("button", { name: "Ver" }).click();
    await viewer.locator(".dv-page h1").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".msg--user .att", { hasText: "acta.docx" }).click();
    await viewer.getByText("muy pesado para mostrarlo aquí").waitFor();
    expect(await viewer.getByRole("link", { name: "Descargar", exact: true }).count()).toBe(1);
    await page.keyboard.press("Escape");
    expect(s.problems).toEqual([]);
  }, 200_000);

  it("si el archivo de Linky tarda, el contenido se ve mientras llega y luego el archivo toma su lugar, salvo que la persona ya lo esté usando", async (ctx) => {
    if (!ui) ctx.skip();
    const s = await scene();
    const page = await s.enter({ width: 1280, height: 860 });
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    const sheet = viewer.getByRole("group", { name: "Página 1", exact: true });
    const content = viewer.locator(".dv-page h1");
    // El archivo llega cuando la prueba lo suelta: nada depende de qué tan rápido va el equipo.
    let release = () => undefined as void;
    const hold = async () => {
      await page.unroute("**/api/files/*/view/**").catch(() => undefined);
      const gate = new Promise<void>((r) => (release = r));
      await page.route("**/api/files/*/view/**", async (r) => {
        await gate;
        await r.continue().catch(() => undefined);
      });
    };
    const view = () => page.locator(".doc-card").first().getByRole("button", { name: "Ver" }).click();

    await hold();
    await view();
    await content.waitFor();
    release();
    await sheet.waitFor();
    await content.waitFor({ state: "hidden" });
    await viewer.getByRole("textbox", { name: /Página actual/ }).waitFor();
    // Elegido a mano, el contenido se queda y las páginas no se asoman por debajo.
    await viewer.getByRole("button", { name: "Contenido" }).click();
    await content.waitFor();
    await sheet.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "hidden" });

    // Si la persona ya está leyendo o buscando en el contenido, no se le cambia lo que ve.
    await hold();
    await view();
    await content.waitFor();
    await page.keyboard.press("Control+f");
    await viewer.getByRole("searchbox", { name: "Buscar en el archivo" }).fill("Norte lidera");
    release();
    await viewer.locator(".v-paper__host").evaluate(async (h) => {
      while (!h.shadowRoot?.querySelectorAll(".frame").length) await new Promise((r) => setTimeout(r, 50));
    });
    await expect.poll(() => viewer.locator(".viewer__count").innerText()).toMatch(/^1 de \d/);
    expect(await content.isVisible()).toBe(true);
    expect(await viewer.getByRole("button", { name: "Contenido" }).getAttribute("aria-pressed")).toBe("true");
    expect(s.problems).toEqual([]);
  }, 200_000);
});
