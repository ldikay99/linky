/**
 * Los turnos entre pestañas (state/turn.ts) con React de desarrollo, que monta cada efecto dos veces, y un navegador que concede un
 * turno aunque ya se haya cancelado (le pasa a Chrome cuando la respuesta y la cancelación se cruzan). Sin Chrome ni Edge se salta.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContext } from "playwright-core";
import type { Work } from "../server/work/index.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { DEV_REACT, buildUi, freePort, readyDist } from "./e2e/ui.js";
import { FAST, GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

let browser: Browser | null = null;
let dist = "";
/** La de desarrollo que ya trae la corrida (LINKY_E2E_DIST), si la hay: no se compila otra. */
let given = "";
beforeAll(async () => {
  const pw = await import("playwright-core").catch(() => null);
  for (const channel of pw ? ["chrome", "msedge"] : []) {
    browser = await pw!.chromium.launch({ channel, headless: true }).catch(() => null);
    if (browser) break;
  }
  if (!browser) return;
  if (DEV_REACT && readyDist()) return void (given = readyDist()!);
  dist = await mkdtemp(path.join(tmpdir(), "linky-ui-dev-"));
  await buildUi(dist, true);
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(async () => {
  await browser?.close();
  if (dist) await rm(dist, { recursive: true, force: true });
}, 120_000);

/** El turno se concede aunque se haya cancelado: así queda en el peor orden posible, siempre. */
async function lateGrants(context: BrowserContext) {
  await context.addInitScript(() => {
    const request = LockManager.prototype.request as (this: LockManager, ...a: unknown[]) => Promise<unknown>;
    LockManager.prototype.request = function (this: LockManager, name: unknown, opts: unknown, cb?: unknown) {
      if (typeof opts === "function") return request.call(this, name, opts);
      const { signal, ...rest } = (opts ?? {}) as { signal?: AbortSignal };
      return signal ? request.call(this, name, rest, cb) : request.call(this, name, opts, cb);
    } as LockManager["request"];
  });
}

describe("turnos entre pestañas (navegador sin ventana)", () => {
  it("si a una pestaña le llega tarde el turno de lo que pasa en vivo, las demás siguen recibiendo los avisos", async (ctx) => {
    if (!browser) ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    let work!: Work;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: given || dist, onRoutes: (r) => void (work = r.work) });
    const { user } = await addMember(a, await bootstrapAdmin(a), "persona.demo@ejemplo.com", "Ana Pérez");
    await a.store.updateUser(user.id, { onboarded: true });
    await a.store.forgetDevices(user.id);
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota" });
    cleanup.push(() => context.close());
    await lateGrants(context);
    const first = await context.newPage();
    await first.goto(origin);
    await first.getByLabel("Correo").fill("persona.demo@ejemplo.com");
    await first.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await first.getByRole("button", { name: "Entrar" }).click();
    await first.getByRole("textbox", { name: "Mensaje" }).waitFor();
    const second = await context.newPage();
    await second.goto(origin);
    await second.getByRole("textbox", { name: "Mensaje" }).waitFor();
    // Las dos ya están escuchando: una lleva la conexión y la otra recibe por el canal entre pestañas.
    await expect.poll(() => first.evaluate(async () => (await navigator.locks.query()).held?.some((l) => l.name === "linky-live"))).toBe(true);
    await first.waitForTimeout(1_000);

    await work.notices.send(user.id, "recordatorio", { title: "Registra tu día", text: "Faltan las horas de hoy." });
    const titles = () => Promise.all([first.title(), second.title()]);
    await expect.poll(titles, { timeout: 15_000 }).toEqual(["(1) Linky", "(1) Linky"]);
  }, 300_000);
});
