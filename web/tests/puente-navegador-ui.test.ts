/**
 * Google por el navegador, en un Chrome real: Linky en una dirección a la que Google no llega y la página del puente al lado.
 * script.google.com se simula con la estructura que tiene de verdad (dos marcos anidados en *-script.googleusercontent.com, con
 * su `sandbox` y sus cabeceras) y dentro va la página que produce el Puente.gs real. Se verifica que conecta con un clic, que el
 * marco oculto reemplaza a la pestaña, que sin él la pestaña basta y sobrevive a una recarga, y que otra página no lee ni ordena.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrowserContext, Page, Route } from "playwright-core";
import { cleanup, runCleanup } from "./e2e/day.js";
import { startGoogleApps, type GoogleApps } from "./e2e/googleApps.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { FAST, GOOD, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const ANA = "ana@empresa.co", ADMIN = "admin@empresa.co";
const PANEL = "https://n-k3jx9prueba-0lu-script.googleusercontent.com";
const SANDBOX = "allow-downloads allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts allow-top-navigation-by-user-activation allow-storage-access-by-user-activation";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(() => ui?.close(), 120_000);

/** ¿Va en un marco? La primera petición de una pestaña recién abierta aún no tiene el suyo. */
function within(route: Route): boolean {
  try {
    return route.request().frame().parentFrame() !== null;
  } catch {
    return false;
  }
}

/** Google para un navegador. `marcos: false`: no deja usar la sesión dentro de otro sitio, así que ahí manda a iniciar sesión. */
async function google(context: BrowserContext, g: GoogleApps, who: { email: string; marcos: boolean }) {
  const pages = new Map<string, string>();
  const runs: string[] = [];
  await context.route("https://script.google.com/**", async (route) => {
    const embedded = within(route);
    if (embedded && !who.marcos) return route.fulfill({ contentType: "text/html", headers: { "X-Frame-Options": "DENY" }, body: "Inicia sesión" });
    const { html, frame } = await g.page(who.email, route.request().url());
    const k = String(pages.size);
    pages.set(k, html);
    return route.fulfill({ contentType: "text/html; charset=utf-8", headers: { "Referrer-Policy": "origin", ...(frame === "ALLOWALL" ? {} : { "X-Frame-Options": "SAMEORIGIN" }) }, body: `<!doctype html><iframe id="sandboxFrame" sandbox="${SANDBOX}" src="${PANEL}/userCodeAppPanel?k=${k}"></iframe>` });
  });
  await context.route(`${PANEL}/**`, async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/run") {
      const { fn, args } = route.request().postDataJSON() as { fn: string; args: unknown[] };
      runs.push(fn);
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ v: await g.run(who.email, fn, ...args) }) });
    }
    if (u.pathname === "/blank") {
      const run = `<script>window.google={script:{run:(()=>{const make=(ok,bad)=>new Proxy({},{get:(_,k)=>k==="withSuccessHandler"?f=>make(f,bad):k==="withFailureHandler"?f=>make(ok,f):(...args)=>void fetch("/run",{method:"POST",body:JSON.stringify({fn:k,args})}).then(r=>r.json()).then(r=>ok&&ok(r.v),e=>bad&&bad(e))});return make()})()}}</script>`;
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html>${run}${pages.get(u.searchParams.get("k")!)}` });
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><iframe name="userHtmlFrame" src="${esc(`/blank${u.search}`)}"></iframe>` });
  });
  return { runs };
}
const inner = (page: Page) => page.frames().find((f) => f.name() === "userHtmlFrame");

async function setup(who: { email: string; marcos: boolean }) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const a = await makeApp("sqlite", "multi", { ownMachine: false, interactiveLogin: false, publicUrl: origin, origins: new Set([origin, "http://127.0.0.1:4780"]) }, FAST, true, { staticDir: ui!.dist });
  const g = await startGoogleApps(() => a.app, { linky: origin, direct: false });
  cleanup.push(g.close);
  const today = new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
  await g.person({ email: ANA, events: [{ id: "e", summary: "Comité de datos", start: { dateTime: `${today}T09:00:00-05:00` }, end: { dateTime: `${today}T10:00:00-05:00` } }] });
  const admin = await bootstrapAdmin(a, ADMIN);
  const { user } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.13");
  await addMember(a, admin, "luis@empresa.co", "Luis Gómez", "203.0.113.14");
  for (const email of [ADMIN, ANA, "luis@empresa.co"]) await a.store.updateUser((await a.store.userByEmail(email))!.id, { onboarded: true });
  await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED });
  await a.app.listen({ host: "127.0.0.1", port });
  cleanup.push(() => a.app.close());
  const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
  cleanup.push(() => context.close());
  const { runs } = await google(context, g, who);
  const enter = async (email: string) => {
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    await page.goto(origin);
    await page.getByLabel("Correo").fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    return page;
  };
  const card = (page: Page) => page.locator(".conn", { has: page.locator(".conn__name", { hasText: /^Google$/ }) });
  const connectors = async (page: Page) => {
    await page.getByRole("button", { name: "Conectores" }).first().click();
    await card(page).locator(".pill").waitFor();
    if (!/is-open/.test((await card(page).getAttribute("class")) ?? "")) await card(page).locator(".conn__head").click();
  };
  const seen = async () => (await a.store.bridge(user.id))?.seenAt ?? 0;
  return { a, g, origin, context, runs, enter, card, connectors, seen, user, today };
}

describe("Google por el navegador de la persona", () => {
  it("conecta con un clic, el marco oculto reemplaza a la pestaña y al abrir Linky otra vez sigue sola", async (ctx) => {
    if (!ui) ctx.skip();
    const w = await setup({ email: ANA, marcos: true });
    const page = await w.enter(ANA);
    const problems: string[] = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    await w.connectors(page);
    const popup = page.waitForEvent("popup");
    await w.card(page).getByRole("button", { name: "Conectar Google" }).click();
    const tab = await popup;
    await page.getByText(`Google conectado como ${ANA}.`).waitFor();
    await expect.poll(async () => inner(tab)?.locator("p").textContent(), { timeout: 40_000 }).toMatch(/Ya puedes cerrar esta pestaña/);
    await tab.close();
    await w.card(page).getByText("Se actualiza solo mientras tienes Linky abierta.").waitFor();
    await w.card(page).locator(".pill", { hasText: "Conectado" }).waitFor();
    await shot(page, "google-navegador");
    expect((await w.a.store.googleDays(w.user.id, "calendario", [w.today]))[0].items.map((e) => e.titulo)).toEqual(["Comité de datos"]);
    // El marco oculto puede hablarle a Linky, pero no leerla ni llevarla a otra dirección.
    for (const f of page.frames().filter((x) => x !== page.mainFrame())) {
      expect(await f.evaluate(() => [() => window.top!.document.title, () => void (window.top!.location.href = "https://ajeno.example/")].map((go) => { try { go(); return "pudo"; } catch (e) { return (e as Error).name; } }))).toEqual(["SecurityError", "SecurityError"]);
    }
    expect(page.url()).toBe(`${w.origin}/`);
    // Chrome bloqueó los tres intentos por el sandbox del marco; aparte de eso, la página no tuvo errores.
    expect(problems.splice(0).map((p) => /navigation of the top-level window is sandboxed/.test(p))).toEqual([true, true, true]);
    expect(await w.g.log()).toEqual([]);
    expect(new Set(w.runs)).toEqual(new Set(["atender"]));
    expect(await page.getByText(`Google conectado como ${ANA}.`).count()).toBeLessThanOrEqual(1);

    const before = Date.now();
    await page.reload();
    await vi.waitFor(async () => expect(await w.seen()).toBeGreaterThan(before), { timeout: 40_000, interval: 300 });
    expect(w.context.pages()).toHaveLength(1); // sin pestañas ni clics
    expect(problems.filter((p) => !/favicon|status of (401|409)/.test(p))).toEqual([]);

    // Otra ventana de Linky no repite el marco.
    const second = await w.context.newPage();
    await second.goto(w.origin);
    await second.getByRole("button", { name: "Conectores" }).first().waitFor();
    await second.waitForTimeout(2_000);
    expect(second.frames().filter((f) => f.url().startsWith("https://script.google.com"))).toEqual([]);

    // Desconectar suelta la página y deja todo como al principio.
    await w.connectors(page);
    await w.card(page).getByRole("button", { name: "Desconectar" }).click();
    await page.getByRole("dialog", { name: "Desconectar Google" }).getByRole("button", { name: "Desconectar" }).click();
    await w.card(page).getByRole("button", { name: "Conectar Google" }).waitFor();
    // La tarjeta cambia con el aviso del servidor y el marco se suelta cuando llega la respuesta de desconectar: apenas después.
    await expect.poll(() => page.frames().some((f) => f.url().startsWith("https://script.google.com")), { timeout: 10_000 }).toBe(false);
  }, 240_000);

  it("si el navegador no deja usar Google en un marco, la pestaña basta: sobrevive a recargar Linky y al cerrarla se dice qué hacer", async (ctx) => {
    if (!ui) ctx.skip();
    const w = await setup({ email: ANA, marcos: false });
    const page = await w.enter(ANA);
    await w.connectors(page);
    const popup = page.waitForEvent("popup");
    await w.card(page).getByRole("button", { name: "Conectar Google" }).click();
    const tab = await popup;
    await page.getByText(`Google conectado como ${ANA}.`).waitFor();
    await expect.poll(async () => inner(tab)?.locator("p").textContent(), { timeout: 40_000 }).toMatch(/Deja esta pestaña abierta/);
    await w.card(page).getByText("Se actualiza mientras tienes Linky y la pestaña de Google abiertas.").waitFor();
    // La pestaña no tiene cómo llegar a Linky, y lo que recibe de ella no le sirve para leerla ni para moverla.
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    expect(tab.isClosed()).toBe(false);

    const before = Date.now();
    await page.reload();
    await vi.waitFor(async () => expect(await w.seen()).toBeGreaterThan(before), { timeout: 60_000, interval: 300 });
    expect(tab.isClosed()).toBe(false);

    await tab.close();
    await w.connectors(page);
    // Sin la pestaña los datos envejecen: el conector lo dice y el botón la vuelve a abrir.
    const row = (await w.a.store.bridge(w.user.id))!;
    const now = vi.spyOn(Date, "now").mockReturnValue(row.seenAt + 20 * 60_000);
    await w.card(page).getByRole("button", { name: "Revisar" }).click();
    await w.card(page).locator(".pill", { hasText: "Por actualizar" }).waitFor();
    await shot(page, "google-por-actualizar");
    now.mockRestore();
    const again = page.waitForEvent("popup");
    await w.card(page).getByRole("button", { name: "Actualizar Google" }).click();
    await again;
    await w.card(page).locator(".pill", { hasText: "Conectado" }).waitFor();
  }, 300_000);

  it("otra página que la abra o la incruste no lee ni ordena nada, y Linky no acepta mensajes que no pidió", async (ctx) => {
    if (!ui) ctx.skip();
    const who = { email: ANA, marcos: true };
    const w = await setup(who);
    const code = `${w.user.id}.${"a".repeat(43)}`;
    await w.context.route("https://ajeno.example/**", (r) => r.fulfill({ contentType: "text/html", body: `<script>window.got=[];addEventListener("message",e=>got.push(e.data));</script><iframe src="${PUBLISHED}?codigo=${code}"></iframe>` }));
    const bad = await w.context.newPage();
    await bad.goto("https://ajeno.example/");
    const child = bad.waitForEvent("popup");
    await bad.evaluate((u) => void ((window as unknown as { tab: Window | null }).tab = window.open(u)), `${PUBLISHED}?codigo=${code}`);
    const opened = await child;
    await expect.poll(() => Boolean(inner(bad) && inner(opened)), { timeout: 40_000 }).toBe(true);
    await bad.waitForTimeout(1_500);
    await bad.evaluate((c) => {
      const order = { puente: c, tipo: "orden", n: 1, tareas: [{ id: "x", tipo: "calendario", desde: 0, hasta: 9e12 }] };
      const t = (window as unknown as { tab: Window }).tab;
      for (const f of [frames[0].frames[0].frames[0], t.frames[0].frames[0]]) f.postMessage(order, "*");
    }, code);
    await bad.waitForTimeout(1_500);
    expect(await bad.evaluate(() => (window as unknown as { got: unknown[] }).got)).toEqual([]);
    expect(w.runs).toEqual([]);
    await bad.close();

    // Una página de Apps Script cualquiera abierta desde Linky, con un código que nadie dio.
    const page = await w.enter(ANA);
    await page.getByRole("button", { name: "Conectores" }).first().waitFor();
    const p2 = page.waitForEvent("popup");
    await page.evaluate((u) => void window.open(u), `${PUBLISHED}?codigo=${code}`);
    await p2;
    await page.waitForTimeout(2_000);
    expect(await w.a.store.bridge(w.user.id)).toBeNull();

    // Con otra cuenta de Google: se dice en las dos pantallas y no queda nada conectado.
    who.email = "intrusa@empresa.co";
    await w.connectors(page);
    const p3 = page.waitForEvent("popup");
    await w.card(page).getByRole("button", { name: "Conectar Google" }).click();
    const tab = await p3;
    await page.getByText(/Entraste a Google como intrusa@empresa\.co/).waitFor();
    await expect.poll(async () => inner(tab)?.locator("h1").textContent(), { timeout: 40_000 }).toBe("No se pudo conectar");
    expect(await w.a.store.bridge(w.user.id)).toBeNull();
    expect(w.runs).toEqual([]);
  }, 240_000);
});
