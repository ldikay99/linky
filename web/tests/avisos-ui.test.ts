/**
 * La pila de avisos (ui/toasts.tsx) desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real
 * en modo del área y Azure simulado: abajo a la derecha, tres a la vista y el resto en «+N avisos», cada uno con su X,
 * el mismo aviso no se apila, no tapa el cuadro de escribir y nada sale sin que la persona haga algo o llegue algo.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { registerRoutes } from "../server/routes.js";
import { FAST, GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { closeTestStores } from "./stores.js";
import { freePort, openUi, type Ui } from "./e2e/ui.js";

const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
let ui: Ui | null = null;
let browser: Chromium | null = null;
const cleanup: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  ui = await openUi();
  browser = ui?.browser ?? null;
}, 300_000);
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn().catch(() => undefined);
  await closeTestStores();
});
afterAll(async () => void (await ui?.close()), 120_000);

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await settle();
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });

/** El área con un líder y una persona; `notices` manda avisos como lo haría el servidor (llegan en vivo). */
async function area() {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let routes: ReturnType<typeof registerRoutes> | null = null;
  const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { workspaces: mock, staticDir: ui!.dist, onRoutes: (r) => void (routes = r) });
  const admin = await bootstrapAdmin(a);
  const camila = await addMember(a, admin, "responsable.demo@ejemplo.com", "Camila Restrepo", "203.0.113.41", { role: "lider", teamTag: "CAMILA RESTREPO" });
  const persona = await addMember(a, admin, "persona.demo@ejemplo.com", "Jonathan Contreras", "203.0.113.42", { leaderId: camila.user.id });
  for (const m of [camila, persona]) {
    await a.store.updateUser(m.user.id, { onboarded: true });
    await a.store.forgetDevices(m.user.id);
  }
  await a.app.listen({ host: "127.0.0.1", port });
  cleanup.push(() => a.app.close());
  const errors: string[] = [];

  /** Entra y anota cada aviso que aparece en pantalla (window.seenToasts). */
  const enter = async (email: string, viewport = { width: 1440, height: 900 }) => {
    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport });
    cleanup.push(() => context.close());
    await context.addInitScript(() => {
      const seen: string[] = [];
      Object.assign(window, { seenToasts: seen });
      new MutationObserver((ms) => {
        for (const m of ms)
          for (const n of m.addedNodes) {
            if (!(n instanceof HTMLElement)) continue;
            for (const t of n.matches(".toast-card") ? [n] : Array.from(n.querySelectorAll(".toast-card"))) seen.push(t.textContent ?? "");
          }
      }).observe(document, { childList: true, subtree: true });
      // Sin notificaciones del sistema: todo sale en la página.
      Object.assign(window, { Notification: undefined });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    // Lo que llega en vivo necesita la conexión abierta.
    const live = page.waitForResponse((r) => r.url().endsWith("/api/live"));
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    await live;
    await settle(300);
    return page;
  };
  const send = (userId: string, kind: "automatizacion" | "recordatorio" | "cuenta", title: string, text: string, extra: { run?: string } = {}) =>
    routes!.work.notices.send(userId, kind, { title, text, link: { tipo: "automatizacion", id: "auto-demo" }, ...extra });
  return { persona, enter, send, errors };
}

const seen = (page: Page) => page.evaluate(() => (window as unknown as { seenToasts: string[] }).seenToasts.slice());
const nav = (page: Page, name: string) => page.locator(".nav-btn", { hasText: name });
const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

describe("la pila de avisos (navegador sin ventana)", () => {
  it("con uso normal no sale ningún aviso: entrar, recorrer los paneles, volver al chat y recargar", async (ctx) => {
    if (!browser) ctx.skip();
    const { enter, errors } = await area();
    const me = await enter("persona.demo@ejemplo.com");
    await settle(1500);
    for (const name of ["Azure", "Mensajes", "Informe de horas", "Avisos", "Conectores"]) {
      await nav(me, name).click();
      await me.getByRole("dialog").first().waitFor();
      await settle(1200);
      await me.keyboard.press("Escape");
      await me.getByRole("dialog").first().waitFor({ state: "detached" });
    }
    await nav(me, "Automatizaciones").click();
    await me.getByRole("main", { name: "Automatizaciones" }).waitFor();
    await settle(1200);
    await me.goBack();
    await me.getByRole("textbox", { name: "Mensaje" }).waitFor();
    await me.reload();
    await me.getByRole("textbox", { name: "Mensaje" }).waitFor();
    await settle(2500);
    expect(await seen(me)).toEqual([]);
    expect(await me.locator(".toast-card").count()).toBe(0);
    expect(errors).toEqual([]);
  }, 180_000);

  it("abajo a la derecha, tres a la vista con «+N avisos», el mismo no se apila, cada uno se cierra y no tapa el cuadro de escribir", async (ctx) => {
    if (!browser) ctx.skip();
    const { persona, enter, send, errors } = await area();
    const me = await enter("persona.demo@ejemplo.com");
    const id = persona.user.id;

    // Cinco que llegan distintos: tres a la vista y «+2 avisos», que abre el panel de Avisos.
    await send(id, "automatizacion", "Arrancar mis Tasks del día", "Quedaron En Curso la #4102 y la #4103.");
    await send(id, "automatizacion", "Revisar el tablero", "Dos Tasks sin fecha de entrega en el Sprint 12.");
    await send(id, "cuenta", "Google conectado", "Linky ya puede leer tu calendario y tu correo.");
    await send(id, "automatizacion", "Informe semanal", "El informe quedó en tu chat con el total por canal y por semana.");
    await send(id, "automatizacion", "Entregar la Task del tablero", "Necesita tu permiso para pasar la #4102 a Entregado.", { run: "run-demo-1" });
    const stack = me.locator(".toasts");
    await stack.getByText("pasar la #4102 a Entregado").waitFor();
    await stack.getByRole("button", { name: "+2 avisos" }).waitFor();
    expect(await me.locator(".toast-card").count()).toBe(3);
    // El que pide permiso lleva sus botones.
    const decide = me.locator(".notice-card", { hasText: "Necesita tu permiso" });
    await decide.getByRole("button", { name: "Permitir", exact: true }).waitFor();
    await decide.getByRole("button", { name: "No permitir" }).waitFor();

    // Fija abajo a la derecha, en el tercio de abajo, y sin tapar el cuadro de escribir.
    const view = me.viewportSize()!;
    const s = await box(me, ".toasts");
    expect(view.width - (s.x + s.width)).toBeLessThanOrEqual(24);
    expect(s.y + s.height).toBeGreaterThan(view.height * 0.66);
    const c = await box(me, ".composer");
    const overlaps = s.x < c.x + c.width && c.x < s.x + s.width && s.y < c.y + c.height && c.y < s.y + s.height;
    expect(overlaps).toBe(false);
    await shot(me, "linky-avisos-1-tres-y-mas");

    // El mismo aviso otra vez renueva el que está en pantalla: uno solo, con ×2.
    await send(id, "automatizacion", "Informe semanal", "El informe quedó en tu chat con el total por canal y por semana.");
    await stack.locator(".toast__times", { hasText: "×2" }).waitFor();
    expect(await me.locator(".toast-card", { hasText: "Informe semanal" }).count()).toBe(1);

    // Cada uno con su X; Esc cierra el último.
    const before = await me.locator(".toast-card").count();
    await me.locator(".toast-card", { hasText: "Informe semanal" }).getByRole("button", { name: "Cerrar aviso" }).click();
    await me.locator(".toast-card", { hasText: "Informe semanal" }).waitFor({ state: "detached" });
    expect(await me.locator(".toast-card").count()).toBe(before);
    await shot(me, "linky-avisos-2-con-decision");
    const last = await me.locator(".toast-card").last().textContent();
    await me.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await me.keyboard.press("Escape");
    await me.locator(".toast-card", { hasText: last!.slice(0, 20) }).waitFor({ state: "detached" });

    // «+N avisos» abre el panel de Avisos.
    await send(id, "automatizacion", "Uno más", "Para ver el agrupado otra vez.");
    await send(id, "automatizacion", "Y otro", "Ahora sí hay más de tres.");
    await stack.locator(".toasts__more").click();
    await me.getByRole("dialog", { name: "Avisos" }).waitFor();
    await me.keyboard.press("Escape");
    await me.getByRole("dialog", { name: "Avisos" }).waitFor({ state: "detached" });

    // Al pasar el mouse el tiempo se detiene; al salir, se van solos (y el que pide permiso se queda).
    await send(id, "automatizacion", "Entregar la Task del informe", "Necesita tu permiso para pasar la #4103 a Entregado.", { run: "run-demo-2" });
    await stack.getByText("pasar la #4103 a Entregado").waitFor();
    await me.locator(".toast-card").first().hover();
    await settle(9_000);
    expect(await me.locator(".toast-card").count()).toBeGreaterThan(1);
    await me.mouse.move(200, 200);
    await me.locator(".toast-card", { hasText: "Y otro" }).waitFor({ state: "detached", timeout: 12_000 });
    expect(await me.locator(".notice-card", { hasText: "#4103 a Entregado" }).count()).toBe(1);
    expect(errors).toEqual([]);
  }, 180_000);

  it("un aviso corto que se repite (Memoria) se renueva y un texto largo se abre con «ver más»", async (ctx) => {
    if (!browser) ctx.skip();
    const { persona, enter, send, errors } = await area();
    const me = await enter("persona.demo@ejemplo.com");
    await me.locator(".user-btn").click();
    await me.getByRole("menuitem", { name: "Memoria" }).click();
    const memory = me.getByRole("dialog", { name: "Memoria" });
    await memory.getByLabel("Algo que Linky debe recordar").fill("Las Tasks del tablero llevan la etiqueta CAMILA RESTREPO.");
    await memory.getByRole("button", { name: "Recordar" }).click();
    await me.locator(".toast", { hasText: "Guardado en la memoria." }).waitFor();
    for (let i = 0; i < 3; i++) {
      await memory.getByLabel("Algo que Linky debe recordar").fill("Las Tasks del tablero llevan la etiqueta CAMILA RESTREPO.");
      await memory.getByRole("button", { name: "Recordar" }).click();
      await settle(300);
    }
    await me.locator(".toast", { hasText: "Linky ya lo recordaba." }).locator(".toast__times", { hasText: "×3" }).waitFor();
    expect(await me.locator(".toast", { hasText: "Linky ya lo recordaba." }).count()).toBe(1);
    // El panel abierto no queda debajo de un montón: a lo sumo los dos de arriba.
    expect(await me.locator(".toast-card").count()).toBeLessThanOrEqual(3);
    await me.keyboard.press("Escape");

    await send(persona.user.id, "automatizacion", "Revisión del sprint", "Linky revisó las HU del Sprint 12: la #4100 no tiene criterios de aceptación, la #4101 tiene el CECO mal formado y la #4102 quedó sin Target Date; además, tres Tasks siguen En Curso sin horas reales registradas desde el lunes.");
    const long = me.locator(".notice-card", { hasText: "Revisión del sprint" });
    await long.getByRole("button", { name: "ver más" }).click();
    await long.getByRole("button", { name: "ver menos" }).waitFor();
    expect(errors).toEqual([]);
  }, 120_000);

  it("en el teléfono: abajo, de lado a lado y solo dos a la vista", async (ctx) => {
    if (!browser) ctx.skip();
    const { persona, enter, send, errors } = await area();
    const me = await enter("persona.demo@ejemplo.com", { width: 390, height: 844 });
    for (const [t, x] of [
      ["Arrancar mis Tasks del día", "Quedaron En Curso la #4102 y la #4103."],
      ["Revisar el tablero", "Dos Tasks sin fecha de entrega en el Sprint 12."],
      ["Informe semanal", "El informe quedó en tu chat."],
    ])
      await send(persona.user.id, "automatizacion", t, x);
    await me.locator(".toasts").getByRole("button", { name: "+1 aviso" }).waitFor();
    expect(await me.locator(".toast-card").count()).toBe(2);
    const s = await box(me, ".toasts");
    expect(s.width).toBeGreaterThan(390 - 24);
    expect(s.y + s.height).toBeGreaterThan(844 * 0.66);
    const c = await box(me, ".composer");
    expect(s.y + s.height).toBeLessThanOrEqual(c.y + 1);
    await shot(me, "linky-avisos-3-telefono");
    expect(errors).toEqual([]);
  }, 120_000);
});
