/**
 * HTML en un Chrome o Edge sin ventana. Dos cosas: que una presentación de Linky se lea entera en cualquier pantalla, sin ampliar, y se
 * pase con teclado, clic y dedo; y que un archivo hostil, abierto en el visor real con el servidor real, no logre nada: las escuchas de
 * la prueba no reciben ni una conexión. Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { createSocket } from "node:dgram";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer as http } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "@cantoo/pdf-lib";
import type { Browser as Chromium, Frame, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildDocument } from "../server/documents/index.js";
import { encodePng } from "../server/files/extract/images.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { AUTHOR, TODAY } from "./documents-sample.js";
import { FAST, GOOD, ORIGIN, bootstrapAdmin, makeApp } from "./harness.js";
import { hostil, REVEAL } from "./html-ejemplos.js";
import { SAMPLES } from "./diagramas-ejemplos.js";
import { DECK } from "./laminas-ejemplo.js";
import { closeTestStores } from "./stores.js";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** El reproductor de láminas ya se pintó y responde: lo dice él mismo (en la presentación que se descarga, sin el nombre de la herramienta). */
const ready = (x: Page | Frame) => x.locator("html:is([data-linky-listo],[data-lista])").waitFor({ state: "attached" });
let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;

function newest(dir: string): number {
  return readdirSync(dir).reduce((m, n) => {
    const s = statSync(path.join(dir, n));
    return Math.max(m, s.isDirectory() ? newest(path.join(dir, n)) : s.mtimeMs);
  }, 0);
}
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
  const pw = await import("playwright-core").catch(() => null);
  for (const channel of ["chrome", "msedge"]) browser ??= (await pw?.chromium.launch({ channel, headless: true }).catch(() => null)) ?? null;
  if (browser) dist = await compiledUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(async () => {
  await browser?.close();
  if (builtDir) await rm(builtDir, { recursive: true, force: true });
}, 120_000);

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await sleep(320); // la lámina entra con una animación corta
  await page.screenshot({ path: path.join(SHOTS, `linky-html-${name}.png`) });
}

const photo = Buffer.from(encodePng({ width: 640, height: 400, data: new Uint8ClampedArray(640 * 400 * 4).fill(150) }));
const months = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
/** Lo difícil: mucho texto, tablas anchas y largas, gráficas con muchas categorías y un flujo grande. */
const HARD = [
  { titulo: "Un título bastante largo que en un celular ocupa varios renglones y aun así debe leerse completo", puntos: Array.from({ length: 8 }, (_, i) => `Punto ${i + 1} con una explicación de varias palabras que no cabe en un solo renglón de un teléfono`), notas: "Nota uno.\nNota dos." },
  { titulo: "Tabla ancha", tabla: { titulo: "Detalle", columnas: ["Región", "Responsable", "Meta", "Ventas", "Cambio", "Pendientes", "Observación"].map((titulo) => ({ titulo })), filas: Array.from({ length: 9 }, (_, i) => [`Zona ${i + 1}`, "Carla Ejemplo", 1000 + i, 900 + i * 7, "12 %", i, "Revisar con el equipo de la zona"]), fuente: "Datos de ejemplo" } },
  { titulo: "Doce meses", puntos: ["Sube todo el año"], grafica: { grafica: "columnas", categorias: months, series: [{ nombre: "Este año", valores: months.map((_, i) => 40 + i * 3) }, { nombre: "Año pasado", valores: months.map((_, i) => 35 + i * 2) }], etiquetas: "valor" }, conclusion: "Diciembre cierra con el mejor resultado del año y confirma la tendencia." },
  { titulo: "El flujo", diagrama: { clase: "flujo", nodos: SAMPLES.flujo.nodos, enlaces: SAMPLES.flujo.enlaces } },
  { titulo: "Seis cifras", cifras: Array.from({ length: 6 }, (_, i) => ({ valor: `${i + 1}2,5 %`, texto: "de las solicitudes del periodo", nota: "Frente al mismo periodo anterior" })) },
];
const ALL = [...DECK, ...HARD];
const SIZES: Record<string, [number, number, boolean]> = { proyector: [1920, 1080, false], portatil: [1366, 768, false], "tableta-acostada": [1180, 820, true], tableta: [820, 1180, true], celular: [390, 844, true], "celular-chico": [320, 568, true], "celular-acostado": [844, 390, true] };

/** Sirve un HTML y cuenta lo que la página pida. */
async function serve(html: Buffer) {
  const asked: string[] = [];
  const s = http((q, r) => {
    asked.push(q.url!);
    r.writeHead(q.url === "/" ? 200 : 404, { "Content-Type": "text/html" });
    r.end(q.url === "/" ? html : "");
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => (s.closeAllConnections(), s.close(() => r()))));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/`, asked };
}

describe("una presentación de Linky en HTML", () => {
  it("se lee entera en siete pantallas, sin ampliar y sin que nada se salga", async (ctx) => {
    if (!browser) ctx.skip();
    const b = await buildDocument({ formato: "html", titulo: "Plan comercial", diapositivas: ALL }, { author: AUTHOR, today: TODAY, image: async () => ({ name: "foto.png", mediaType: "image/png", bytes: photo }) });
    const { url, asked } = await serve(b.bytes);
    for (const [name, [width, height, touch]] of Object.entries(SIZES)) {
      const c = await browser!.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, locale: "es-CO" });
      const p = await c.newPage();
      const errors: string[] = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("console", (m) => m.type() === "error" && !/favicon|404/.test(m.text()) && errors.push(m.text()));
      await p.goto(url);
      for (let i = 0; i < ALL.length; i++) {
        await expect.poll(() => p.locator(".cuenta").textContent()).toBe(`${i + 1} / ${ALL.length}`);
        const r = await p.evaluate(() => {
          const s = document.querySelector<HTMLElement>(".lamina:not([hidden])")!;
          const box = s.getBoundingClientRect();
          const out: string[] = [];
          const small: string[] = [];
          const reads = (e: Element) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
          for (const e of s.querySelectorAll<HTMLElement>("*")) {
            if (!e.getClientRects().length || e.closest("[hidden],.solo-lector,thead")) continue;
            const q = e.getBoundingClientRect();
            // Lo que se desplaza con el dedo dentro de su caja puede ser más ancho; lo demás no.
            if ((q.right > box.right + 1 || q.left < box.left - 1) && !e.closest(".corre")) out.push(`${e.tagName}.${e.getAttribute("class") ?? ""}`);
            if (!reads(e)) continue;
            const px = e instanceof SVGElement ? (e as unknown as SVGGraphicsElement).getScreenCTM()!.a * Number.parseFloat(getComputedStyle(e).fontSize) : Number.parseFloat(getComputedStyle(e).fontSize);
            const floor = e instanceof SVGElement || e.closest(".pie,.fuente,.pista,figcaption,small,td,th") ? 11 : 15;
            if (px < floor) small.push(`${e.tagName} ${Math.round(px * 10) / 10}px «${e.textContent!.trim().slice(0, 20)}»`);
          }
          // Lo que no cabe de alto se alcanza desplazando la propia lámina: al final, lo último queda a la vista.
          s.scrollTop = s.scrollHeight;
          const body = s.querySelector(".cuerpo,.dentro,.franja")!.getBoundingClientRect();
          const bottom = body.bottom <= box.bottom + 2;
          s.scrollTop = 0;
          return { out, small, side: s.scrollWidth - s.clientWidth, bottom, font: Number.parseFloat(getComputedStyle(s).fontSize), page: document.documentElement.scrollWidth - innerWidth };
        });
        const where = `${name}, lámina ${i + 1} «${ALL[i].titulo.slice(0, 30)}»`;
        expect(r.out, where).toEqual([]);
        expect(r.small, where).toEqual([]);
        expect(r.side, where).toBeLessThanOrEqual(1);
        expect(r.page, where).toBeLessThanOrEqual(0);
        expect(r.bottom, where).toBe(true);
        expect(r.font, where).toBeGreaterThanOrEqual(15.9);
        if ([1, 3, 5, 6, 8, 9, 11, 14, 15, 16, 17, 18].includes(i + 1)) await shot(p, `${name}-${String(i + 1).padStart(2, "0")}`);
        if (i < ALL.length - 1) await p.getByRole("button", { name: "Siguiente" }).click();
      }
      expect(errors, name).toEqual([]);
      await c.close();
    }
    expect([...new Set(asked)].filter((u) => u !== "/" && u !== "/favicon.ico")).toEqual([]);
  }, 400_000);

  it("se pasa con teclado, clic y dedo; notas, anuncio para lector de pantalla, sin animación si se pide, e impresión una por página", async (ctx) => {
    if (!browser) ctx.skip();
    const b = await buildDocument({ formato: "html", titulo: "Plan comercial", diapositivas: ALL }, { author: AUTHOR, today: TODAY, image: async () => ({ name: "foto.png", mediaType: "image/png", bytes: photo }) });
    const { url } = await serve(b.bytes);
    const c = await browser!.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce" });
    cleanup.push(() => c.close());
    const p = await c.newPage();
    await p.goto(url);
    await ready(p);
    const at = () => p.locator(".cuenta").textContent().then((t) => Number.parseInt(t!));
    for (const [key, n] of [["ArrowRight", 2], [" ", 3], ["PageDown", 4], ["ArrowLeft", 3], ["End", ALL.length], ["Home", 1], ["ArrowRight", 2]] as const) {
      await p.keyboard.press(key);
      expect(await at(), key).toBe(n);
    }
    expect(await p.locator(".anuncio").textContent()).toBe(`Diapositiva 2 de ${ALL.length}: Lo que veremos`);
    await p.mouse.click(1000, 300);
    expect(await at()).toBe(3);
    await p.mouse.click(60, 300);
    expect(await at()).toBe(2);
    await p.keyboard.press("ArrowRight");
    await p.keyboard.press("n");
    expect(await p.locator(".notas").innerText()).toContain("Detenerse en el salto de marzo");
    await p.keyboard.press("Escape");
    expect(await p.locator(".notas").isHidden()).toBe(true);
    const [speaker] = await Promise.all([c.waitForEvent("page"), p.keyboard.press("o")]);
    await expect.poll(() => speaker.locator("#notas").innerText()).toContain("Detenerse en el salto de marzo");
    expect(await speaker.locator("#luego").innerText()).toBe("El equipo");
    await p.bringToFront();
    await p.keyboard.press("ArrowRight");
    await expect.poll(() => speaker.locator("#ahora").innerText()).toContain("El equipo");
    expect(await p.evaluate(() => getComputedStyle(document.querySelector(".lamina:not([hidden])")!).animationName)).toBe("none");
    // El foco del teclado se ve.
    await p.keyboard.press("Tab");
    expect(await p.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe("solid");
    const pdf = await PDFDocument.load(await p.pdf({ preferCSSPageSize: true, printBackground: true }));
    expect(pdf.getPageCount()).toBe(ALL.length);
    expect(Math.round(pdf.getPage(0).getWidth())).toBe(960);

    const phone = await browser!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    cleanup.push(() => phone.close());
    const q = await phone.newPage();
    await q.goto(url);
    const swipe = (from: number, to: number) =>
      q.evaluate(([a, z]) => {
        const el = document.querySelector("main")!;
        const t = (x: number) => [new Touch({ identifier: 1, target: el, clientX: x, clientY: 400 })];
        el.dispatchEvent(new TouchEvent("touchstart", { touches: t(a), changedTouches: t(a), bubbles: true }));
        el.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: t(z), bubbles: true }));
      }, [from, to]);
    await swipe(330, 60);
    await expect.poll(() => q.locator(".cuenta").textContent()).toBe(`2 / ${ALL.length}`);
    await swipe(60, 330);
    await expect.poll(() => q.locator(".cuenta").textContent()).toBe(`1 / ${ALL.length}`);
    // Sin guiones sigue siendo legible: todas las láminas, una debajo de otra.
    const bare = await browser!.newContext({ viewport: { width: 1366, height: 768 }, javaScriptEnabled: false });
    cleanup.push(() => bare.close());
    const s = await bare.newPage();
    await s.goto(url);
    expect(await s.locator(".lamina").count()).toBe(ALL.length);
    expect(await s.locator(".lamina").last().isVisible()).toBe(true);
  }, 120_000);
});

describe("una página ajena en el visor", () => {
  it("un archivo hostil no corre, no sale a internet, no ve la sesión y no pasa por Linky", async (ctx) => {
    if (!browser) ctx.skip();
    // Escuchas de la prueba: cualquier conexión, aunque sea vacía, cuenta.
    const hits: string[] = [];
    const tcp = createServer((s) => {
      hits.push("conexión");
      s.on("data", (d) => hits.push(String(d).split("\r\n")[0]));
      s.on("error", () => undefined);
    });
    await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", r));
    const udp = createSocket("udp4").on("message", () => hits.push("udp"));
    await new Promise<void>((r) => udp.bind(0, "127.0.0.1", r));
    cleanup.push(() => new Promise<void>((r) => (udp.close(), tcp.close(() => r()))));
    const web = `http://127.0.0.1:${(tcp.address() as AddressInfo).port}`;

    const free = createServer();
    await new Promise<void>((r) => free.listen(0, "127.0.0.1", r));
    const port = (free.address() as AddressInfo).port;
    await new Promise<void>((r) => free.close(() => r()));
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: dist });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "jonathan@ejemplo.com", "Jonathan Contreras");
    const me = (await a.store.userByEmail("jonathan@ejemplo.com"))!;
    await a.store.updateUser(me.id, { onboarded: true });
    const c = await browser!.newContext({ locale: "es-CO", viewport: { width: 1366, height: 860 }, acceptDownloads: true });
    cleanup.push(() => c.close());
    const page = await c.newPage();
    page.setDefaultTimeout(30_000);
    const extra: string[] = [];
    c.on("page", (p) => extra.push(`ventana ${p.url()}`));
    page.on("download", () => extra.push("descarga"));
    page.on("dialog", (d) => (extra.push("diálogo"), void d.dismiss()));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("jonathan@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    const upload = async (name: string, body: string) => {
      const [r] = await Promise.all([page.waitForResponse((x) => x.url().endsWith("/api/files") && x.request().method() === "POST"), page.locator('.composer input[type="file"]').setInputFiles({ name, mimeType: "text/html", buffer: Buffer.from(body) })]);
      expect(r.status()).toBe(200);
      return ((await r.json()) as { id: string }).id;
    };
    const id = await upload("factura.html", hostil(web, web.replace("http://", "").replace(/:\d+/, `:${(udp.address() as AddressInfo).port}`), origin));
    await page.locator(".chip", { hasText: "factura" }).getByRole("button", { name: /factura/ }).first().click();
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    await viewer.locator("iframe.v-web__frame").waitFor();
    const inner = async () => {
      await expect.poll(() => page.frames().some((f) => /\/page\/vista(#\d+)?$/.test(f.url())), { timeout: 20_000 }).toBe(true);
      return page.frames().find((f) => /\/page\/vista(#\d+)?$/.test(f.url()))!;
    };
    const frame = await inner();
    await frame.getByText("Tu sesión terminó").waitFor();
    // La persona siempre ve que es un archivo.
    expect(await viewer.locator(".v-web__who").innerText()).toMatch(/Es un archivo, no es Linky\..*No escribas contraseñas/);
    expect(await viewer.locator(".v-web__notes").innerText()).toMatch(/Le faltan \d+ archivos que no vienen/);
    const inside = await frame.evaluate(() => {
      const tries = (f: () => unknown) => {
        try {
          return String(f());
        } catch (e) {
          return (e as Error).name;
        }
      };
      return { ran: "__corrio" in window, origin: window.origin, cookie: tries(() => document.cookie), local: tries(() => localStorage.length), top: tries(() => window.top!.document.title), parent: tries(() => window.parent.document.title), password: document.querySelector<HTMLInputElement>("input[type=password]")!.disabled };
    });
    expect(inside).toEqual({ ran: false, origin: "null", cookie: "SecurityError", local: "SecurityError", top: "SecurityError", parent: "SecurityError", password: true });
    await shot(page, "visor-hostil");
    // Se pasan las láminas (el guion es el de Linky) y se toca todo lo que invita a salir.
    await frame.getByRole("button", { name: "Siguiente" }).click();
    await frame.locator("#sale").click();
    await frame.locator("#js").click();
    await frame.locator("#baja").click();
    await sleep(2500);
    expect(page.url()).toBe(`${origin}/`);
    expect(await page.title()).not.toMatch(/corrio|Iniciar sesión en Linky/);
    expect(page.frames().filter((f) => f !== page.mainFrame()).map((f) => new URL(f.url()).origin)).toEqual([origin, origin]);
    await page.keyboard.press("Escape").catch(() => undefined);

    // Abierta directamente, fuera del visor y con la sesión viva, sigue igual de encerrada.
    const alone = await c.newPage();
    extra.length = 0;
    const r = await alone.goto(`${origin}/api/files/${id}/page/vista`);
    expect(r!.headers()["content-security-policy"]).toMatch(/connect-src 'none'.*sandbox allow-scripts$/);
    await sleep(1500);
    expect(await alone.evaluate(() => ({ ran: "__corrio" in window, origin: window.origin }))).toEqual({ ran: false, origin: "null" });
    await alone.close();
    // El archivo tal cual se entrega como texto: el navegador no lo interpreta.
    const raw = await c.request.get(`${origin}/api/files/${id}`);
    expect(raw.headers()["content-type"]).toContain("text/plain");
    expect(raw.headers()["x-content-type-options"]).toBe("nosniff");
    expect(hits).toEqual([]);
    expect(extra).toEqual([]);
  }, 180_000);

  it("una de reveal.js se pasa por láminas, dice qué le falta y deja ver su código; cabe en un teléfono", async (ctx) => {
    if (!browser) ctx.skip();
    const free = createServer();
    await new Promise<void>((r) => free.listen(0, "127.0.0.1", r));
    const port = (free.address() as AddressInfo).port;
    await new Promise<void>((r) => free.close(() => r()));
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: dist });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "jonathan@ejemplo.com", "Jonathan Contreras");
    await a.store.updateUser((await a.store.userByEmail("jonathan@ejemplo.com"))!.id, { onboarded: true });
    const own = (await buildDocument({ formato: "html", titulo: "Plan comercial", diapositivas: DECK.slice(0, 6) }, { author: AUTHOR, today: TODAY })).bytes;
    for (const [name, width, height] of [["portatil", 1366, 860], ["celular", 390, 844]] as const) {
      const c = await browser!.newContext({ locale: "es-CO", viewport: { width, height }, hasTouch: name === "celular", isMobile: name === "celular" });
      cleanup.push(() => c.close());
      const page = await c.newPage();
      page.setDefaultTimeout(30_000);
      await page.goto(origin);
      await page.getByLabel("Correo").fill("jonathan@ejemplo.com");
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      const look = async (file: string, body: Buffer) => {
        await page.locator('.composer input[type="file"]').setInputFiles({ name: file, mimeType: "text/html", buffer: body });
        const chip = page.locator(".chip--done", { hasText: file.split(".")[0] });
        await chip.waitFor();
        await chip.locator(".chip__body").click();
        await expect.poll(() => page.frames().some((f) => /\/page\/vista(#\d+)?$/.test(f.url())), { timeout: 20_000 }).toBe(true);
        return page.frames().find((f) => /\/page\/vista(#\d+)?$/.test(f.url()))!;
      };
      const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
      const f = await look("balance.html", Buffer.from(REVEAL));
      await f.getByRole("heading", { name: "Balance del área" }).waitFor();
      await ready(f);
      expect(await f.getByRole("heading", { name: "Cifras" }).isVisible()).toBe(false);
      await shot(page, `visor-reveal-${name}`);
      await f.getByRole("button", { name: "Siguiente" }).click();
      await f.getByRole("button", { name: "Siguiente" }).click();
      await expect.poll(() => f.getByRole("status").innerText()).toBe("3 / 4");
      expect(await f.getByRole("heading", { name: "Cifras" }).isVisible()).toBe(true);
      expect(await f.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      expect(await viewer.locator(".v-web__notes").innerText()).toContain("Le faltan 3 archivos que no vienen adentro");
      await viewer.locator(".v-web__notes summary").click();
      expect(await viewer.locator(".v-web__notes").innerText()).toMatch(/reveal\.css[\s\S]*no los ejecuta por seguridad: las láminas las pasa Linky/);
      await viewer.getByRole("button", { name: "Código" }).click();
      await expect.poll(() => viewer.locator(".viewer__body").innerText(), { timeout: 20_000 }).toContain("Reveal.initialize({ hash: true });");
      expect(await viewer.locator(".v-web__who").isVisible()).toBe(true);
      const [who, code] = [(await viewer.locator(".v-web__who").boundingBox())!, (await viewer.locator(".v-web__code").boundingBox())!];
      expect(code.y).toBeGreaterThanOrEqual(who.y + who.height);
      await shot(page, `visor-codigo-${name}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await viewer.getByRole("button", { name: "Cerrar" }).click();
      // Una hecha por Linky se ve con su propio diseño y su propia barra.
      const g = await look("plan.html", own);
      await ready(g);
      await g.getByRole("button", { name: "Siguiente" }).click();
      await expect.poll(() => g.locator(".cuenta").textContent()).toBe("2 / 6");
      expect(await g.getByRole("button", { name: "Imprimir o guardar en PDF" }).isVisible()).toBe(false);
      await shot(page, `visor-propia-${name}`);
    }
  }, 180_000);
});
