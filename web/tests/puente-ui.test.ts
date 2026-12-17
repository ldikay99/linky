/**
 * Google, hojas, Ripor y Google Chat en la interfaz del servidor del área, como los ve cada persona: el admin publica el puente,
 * cada quien conecta su Google en otra pestaña, el líder comparte filas y la persona deshace un cambio. En pantalla grande y en
 * celular, sin que nada se salga del ancho. El puente es el Puente.gs real en un Apps Script simulado.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright-core";
import type { Google } from "../server/puente/index.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { LINKY, startGoogleApps } from "./e2e/googleApps.js";
import { choose, freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { FAST, GOOD, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const ANA = "ana@empresa.co", LIDER = "lider@empresa.co", ADMIN = "admin@empresa.co";
const SHEET = "1HojaDelEquipoDePrueba0123456789abcdefghijklm";

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(() => ui?.close(), 120_000);

describe("Google, hojas, Ripor y Chat en la interfaz", () => {
  it("de publicar el puente a deshacer un cambio en la hoja", async (ctx) => {
    if (!ui) ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    let google!: Google;
    const a = await makeApp("sqlite", "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY, origins: new Set([origin, "http://127.0.0.1:4780"]) }, FAST, true, { staticDir: ui!.dist, puente: { waitMs: 30_000, lapsPerMinute: 100_000, clock: () => Date.parse("2026-12-16T10:00:00-05:00") }, onRoutes: (r) => void (google = r.google) });
    const g = await startGoogleApps(() => a.app);
    cleanup.push(g.close);
    await g.file({ id: SHEET, title: "Cronograma de Datos", sheets: [{ gid: 7, name: "Diciembre", data: [["Proyecto", "Responsable", "Lunes"], ["Tablero", "Ana Pérez", 1], ["Reporte", "Luis Gómez", 2]] }] });
    const admin = await bootstrapAdmin(a, ADMIN);
    const { user: jefe } = await addMember(a, admin, LIDER, "Persona Líder", "203.0.113.12", { role: "lider" });
    const { user: ana } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.13", { leaderId: jefe.id });
    for (const email of [ADMIN, LIDER, ANA]) await a.store.updateUser((await a.store.userByEmail(email))!.id, { onboarded: true });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    // Los minutos pasan para quien ya conectó.
    let on = true;
    const minutes = (async () => {
      while (on) {
        for (const email of [LIDER, ANA]) await g.tick(email);
        await new Promise((r) => setTimeout(r, 150));
      }
    })();
    cleanup.push(async () => {
      on = false;
      await minutes;
    });

    const enter = async (email: string, size = { width: 1280, height: 900 }): Promise<Page> => {
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: size });
      cleanup.push(() => context.close());
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
      await context.route("https://script.google.com/**", async (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<h1>${await g.open(email, route.request().url())}</h1>` }));
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      await page.goto(origin);
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      return page;
    };
    const fits = async (page: Page, name: string) => {
      expect(await page.evaluate(() => [...document.querySelectorAll(".sheet__body, .sheet__body *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && !/^(INPUT|CODE|PRE|SVG)$/i.test(e.tagName) && getComputedStyle(e).overflowX !== "hidden" && getComputedStyle(e).display !== "inline" && e.clientWidth > 0).map((e) => e.className)), name).toEqual([]);
      await shot(page, name);
    };
    const card = (page: Page, name: string) => page.locator(".conn", { has: page.locator(".conn__name", { hasText: new RegExp(`^${name}$`) }) });
    const unfold = async (c: ReturnType<typeof card>) => {
      if (!/is-open/.test((await c.getAttribute("class")) ?? "")) await c.locator(".conn__head").click();
    };
    const connectors = async (page: Page) => {
      await page.getByRole("button", { name: "Conectores" }).first().click();
      await card(page, "Google").locator(".pill").waitFor();
    };
    const connectGoogle = async (page: Page, email: string) => {
      // Linky tarda: lo que se pregunte en ese rato se responde junto, y aun así debe haber un solo aviso.
      const status = "**/api/connectors/google/puente";
      let asked = 0, release = 0;
      await page.route(status, async (route) => {
        asked++;
        release ||= Date.now() + 7_000;
        await new Promise((r) => setTimeout(r, Math.max(0, release - Date.now())));
        await route.continue();
      });
      const popup = page.waitForEvent("popup");
      await card(page, "Google").getByRole("button", { name: "Conectar Google" }).click();
      const tab = await popup;
      await tab.getByText("Listo", { exact: false }).waitFor();
      await page.getByText(`Google conectado como ${email}.`).first().waitFor();
      expect(await page.getByText(`Google conectado como ${email}.`).count()).toBe(1);
      expect(asked).toBe(1);
      await page.unroute(status);
      await tab.close();
    };

    // ---- admin: los pasos, el código con la dirección de esta Linky y la dirección que deja
    const boss = await enter(ADMIN);
    await boss.locator(".user-btn").click();
    await boss.getByRole("menuitem", { name: "Personas" }).click();
    await boss.getByRole("tab", { name: "Plataforma" }).click();
    const bridge = boss.locator(".bridge");
    await bridge.getByText("Cómo se publica").waitFor();
    await bridge.scrollIntoViewIfNeeded();
    await fits(boss, "puente-admin");
    await bridge.getByRole("button", { name: "Copiar Puente.gs" }).click();
    await bridge.getByText("Copiado").waitFor();
    const copied = await boss.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain(`var LINKY = '${LINKY}';`);
    expect(copied).not.toContain("example.com");
    await bridge.getByLabel("Dirección de la aplicación web").fill(PUBLISHED);
    await bridge.getByRole("button", { name: "Guardar" }).click();
    await bridge.getByText(/Publicado\. 0 de 3 personas/).waitFor();

    // ---- líder: conecta, vincula la hoja y comparte solo las filas de Ana
    const lead = await enter(LIDER);
    await connectors(lead);
    await connectGoogle(lead, LIDER);
    await card(lead, "Google").locator(".pill", { hasText: "Conectado" }).waitFor();
    await lead.getByLabel("Enlace de la hoja").fill("esto no es un enlace");
    await lead.getByRole("button", { name: "Vincular" }).click();
    await lead.getByText("Pega el enlace de una hoja de cálculo de Google.").waitFor();
    await lead.getByLabel("Enlace de la hoja").fill(`https://docs.google.com/spreadsheets/d/${SHEET}/edit`);
    await lead.getByRole("button", { name: "Vincular" }).click();
    await lead.getByText("«Cronograma de Datos» vinculada.").waitFor();
    await lead.getByRole("button", { name: "Equipo" }).click();
    await choose(lead.getByLabel("Qué puede cambiar"), /Responsable/);
    await lead.getByRole("button", { name: "Compartir" }).click();
    await lead.getByText("Escribe el nombre como aparece en la hoja.").waitFor();
    await lead.getByLabel("Su nombre en la hoja").fill("Ana Pérez");
    await lead.getByRole("button", { name: "Compartir" }).click();
    await lead.getByText("Diciembre: filas con Responsable = Ana Pérez").waitFor();
    await fits(lead, "hojas-lider");

    // ---- Ana en el celular: conecta, ve su parte, deshace un cambio
    const phone = await enter(ANA, { width: 390, height: 844 });
    const menu = () => phone.getByRole("button", { name: "Abrir barra lateral" }).click();
    await menu();
    await connectors(phone);
    await connectGoogle(phone, ANA);
    await phone.getByText("De Persona Líder · Diciembre: filas con Responsable = Ana Pérez").waitFor();
    const me = (await a.store.userById(ana.id))!;
    const p = await google.sheets.prepare(me, { hoja: "Cronograma de Datos", cambios: [{ celda: "C2", valor: 3 }] });
    expect(await google.sheets.apply(me, p.id, p.snapshotHash)).toMatchObject({ ok: true });
    await phone.reload();
    await menu();
    await connectors(phone);
    await unfold(card(phone, "Google"));
    await phone.getByText("Últimos cambios").click();
    await phone.getByText("C2 · Lunes · Tablero: 1 → 3").waitFor();
    await fits(phone, "hojas-celular");
    await phone.getByRole("button", { name: "Deshacer" }).click();
    await phone.getByRole("dialog", { name: "Deshacer este cambio" }).getByRole("button", { name: "Deshacer" }).click();
    await phone.getByText("La hoja volvió a como estaba.").waitFor();
    expect((await g.read(SHEET, 7)).cells.C2).toBe(1);

    // ---- Ripor: el botón se puede arrastrar y no corre en la página de Linky
    const ripor = card(lead, "Ripor");
    await unfold(ripor);
    await ripor.getByRole("button", { name: "Conectar Ripor" }).click();
    const drag = ripor.getByText("Conectar con Linky");
    await vi.waitFor(async () => expect(await drag.getAttribute("href")).toMatch(/^javascript:/));
    await drag.click();
    await lead.getByText(/No lo pulses aquí/).waitFor();
    await drag.scrollIntoViewIfNeeded();
    await fits(lead, "ripor-boton");

    // ---- Google Chat: el líder pega el enlace para su equipo
    const chat = card(lead, "Google Chat");
    await unfold(chat);
    await chat.getByLabel("Enlace del espacio").fill("https://chat.googleapis.com/v1/spaces/AAAA/messages?key=a1&token=b2");
    await chat.getByLabel("Nombre del espacio").fill("Equipo de Datos");
    await chat.getByText("Que también lo use mi equipo").click();
    await chat.getByRole("button", { name: "Conectar Google Chat" }).click();
    await chat.getByText(/y tu equipo también/).waitFor();
    await fits(lead, "chat-espacio");
  }, 300_000);
});
