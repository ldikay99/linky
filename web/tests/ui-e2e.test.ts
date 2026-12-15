/**
 * Punta a punta desde el navegador: la misma interfaz compilada que se despliega, servida por el servidor real, en un
 * Chrome o Edge sin ventana (playwright-core del repo). La persona entra con su correo y contraseña, pide registrar su
 * día en el chat, aprueba las horas de Azure y el reporte de Ripor con los botones de las tarjetas, y se verifica lo
 * que llegó a los servidores simulados (tests/e2e/fakes.ts): cada escritura una vez y la jornada completa.
 * El modelo, Azure DevOps y Ripor son simulados como en day-e2e.test.ts; nunca se toca nada real.
 * Sin Chrome ni Edge en el equipo la prueba se salta y lo dice.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas de la interfaz en cada paso.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FAST, GOOD, ORIGIN, bootstrapAdmin, makeApp } from "./harness.js";
import { assertNoRealNetwork, cleanup, expectAzureWrites, expectRiporWrite, proposal, report, runCleanup, world } from "./e2e/day.js";
import { ME } from "./e2e/fakes.js";
import { steppedAi } from "./e2e/turns.js";
import { closeTestStores } from "./stores.js";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;
let skipReason = "";

/** Fecha de modificación más reciente bajo una carpeta. */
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

async function until(what: string, cond: () => boolean | Promise<boolean>, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(200);
  }
  throw new Error(`Tiempo agotado esperando: ${what}`);
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

describe("registro de un día desde la interfaz del chat (navegador sin ventana)", () => {
  it("la persona entra, pide registrar su día, aprueba Azure y Ripor en las tarjetas y todo queda escrito una vez", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const w = await world("2026-11-25", "2026-11-24", { overrides: { origins: new Set([ORIGIN, origin]), port }, staticDir: dist });
    await w.a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => w.a.app.close());
    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    // Entrar con correo y contraseña.
    await page.goto(origin);
    await page.getByLabel("Correo").fill(ME.mail);
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();

    // Pedir el registro del día.
    const box = page.getByRole("textbox", { name: "Mensaje" });
    await box.waitFor({ timeout: 30_000 });
    await box.fill(`Registra mi día ${w.day} en Azure y Ripor`);
    await page.getByRole("button", { name: "Enviar" }).click();

    // Tarjeta de permiso de las horas de Azure: hasta el clic no se escribe nada.
    const approve = page.getByRole("button", { name: "Permitir", exact: true });
    await approve.first().waitFor({ timeout: 120_000 });
    expect(await approve.count()).toBe(1);
    await sleep(500);
    expect(w.azure.writes()).toEqual([]);
    expect(w.ripor.posts).toEqual([]);
    await shot(page, "1-aprobar-horas-azure");
    await approve.click();

    // Azure aplicado; aparece la tarjeta de Ripor y Ripor sigue sin escribirse hasta aprobarla.
    await until("las horas en Azure", () => w.azure.writes().length === 2);
    await until("la tarjeta de Ripor", async () => (await approve.count()) === 1 && (await approve.isEnabled()) && w.ripor.hits.some((h) => h.path === "/u/horas/getReport"));
    expect(w.ripor.posts).toEqual([]);
    await shot(page, "2-aprobar-ripor");
    await approve.click();

    const done = page.getByText("Listo: tu día quedó registrado en Azure y en Ripor.");
    await done.waitFor({ timeout: 120_000 });
    expect(await approve.count()).toBe(0);
    await done.scrollIntoViewIfNeeded();
    await shot(page, "3-dia-registrado");
    report("interfaz", w);

    const user = (await w.a.store.userByEmail(ME.mail))!;
    const [conversation] = await w.a.store.listConversations(user.id);
    const prop = await proposal(w, conversation.id);
    expectAzureWrites(w, prop);
    expectRiporWrite(w, 8.5);
    expect(w.azure.hoursOn(w.day)).toBe(8.5);
    expect(w.ripor.hoursOn(w.day)).toBe(8.5);
    expect(pageErrors).toEqual([]);
    assertNoRealNetwork(w);
  }, 300_000);
});

describe("chats que siguen trabajando en la interfaz (navegador sin ventana)", () => {
  it("cambiar de chat o recargar no corta el trabajo; la barra marca los que trabajan y los que terminaron; máximo 3 a la vez", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz: prueba saltada (${skipReason}).\n`);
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

    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1366, height: 768 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    // La primera lista de chats llega tarde, pedida antes de crear el primero: no debe borrarlo de la barra.
    await page.route(
      "**/api/conversations",
      async (route) => {
        const response = await route.fetch();
        await sleep(4_000);
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.goto(origin);
    await page.getByLabel("Correo").fill("jonathan@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();

    const box = page.getByLabel("Mensaje", { exact: true });
    const row = (title: string) => page.locator(".conv", { hasText: title });
    const answer = page.locator(".msg--assistant").last();
    const ask = async (text: string) => {
      const n = turns.length;
      await box.fill(text);
      await box.press("Enter");
      await until(`empieza «${text}»`, () => turns.length > n, 30_000);
      return turns[n];
    };
    const fresh = () => page.locator(".nav-btn--primary").click();

    await box.waitFor({ timeout: 30_000 });
    const one = await ask("Revisa mis Tasks del sprint");
    one.say("Estoy revisando tus Tasks. ");
    await answer.getByText("Estoy revisando tus Tasks.").waitFor();
    await sleep(4_500);
    await row("Revisa mis Tasks").getByLabel("Trabajando").waitFor({ timeout: 5_000 });

    // Otro chat mientras el primero trabaja; el primero sigue y termina fuera de la vista.
    await fresh();
    const two = await ask("Resume mis reuniones de la semana");
    two.say("Tienes tres reuniones confirmadas. ");
    await answer.getByText("Tienes tres reuniones").waitFor();
    expect(one.aborted).toBe(false);
    await shot(page, "trabajando-1-dos-chats");

    // Recargar a mitad: se ve lo escrito y lo que sigue llegando.
    await page.reload();
    await answer.getByText("Tienes tres reuniones").waitFor({ timeout: 30_000 });
    two.say("La primera es el martes a las 9.");
    await answer.getByText("La primera es el martes a las 9.").waitFor();
    expect(two.aborted).toBe(false);
    await page.getByRole("button", { name: "Detener respuesta" }).waitFor();

    await fresh();
    const three = await ask("Prepara el resumen del mes");
    three.say("Voy por la segunda semana.");
    await fresh();
    await box.fill("Una cuarta tarea");
    await box.press("Enter");
    await page.getByText("Ya tienes 3 chats trabajando a la vez.").waitFor();
    expect(turns).toHaveLength(3);
    expect(await box.inputValue()).toBe("Una cuarta tarea"); // lo escrito no se pierde
    await shot(page, "trabajando-2-maximo-tres");

    one.say("Todas cumplen las reglas del área.");
    one.end();
    await row("Revisa mis Tasks").getByLabel("Respuesta nueva").waitFor({ timeout: 15_000 });
    await shot(page, "trabajando-3-termino-fuera-de-la-vista");
    await row("Revisa mis Tasks").locator(".conv__open").click();
    await answer.getByText("Estoy revisando tus Tasks. Todas cumplen las reglas del área.").waitFor();
    await row("Revisa mis Tasks").getByLabel("Respuesta nueva").waitFor({ state: "detached" });

    // Detener solo detiene el chat abierto.
    await row("Prepara el resumen").locator(".conv__open").click();
    await page.getByRole("button", { name: "Detener respuesta" }).click();
    await answer.getByText("Detenido.").waitFor();
    expect(three.aborted).toBe(true);
    expect(two.aborted).toBe(false);
    await shot(page, "trabajando-4-detenido");
    two.end();
    await until("no queda ninguno trabajando", async () => (await page.locator(".conv__working").count()) === 0, 15_000);
    expect(pageErrors).toEqual([]);
  }, 180_000);
});

describe("modos de permiso en la interfaz (navegador sin ventana)", () => {
  it("normal aplica lo simple y pide permiso para entregar; el pendiente se recuerda; acceso total no pregunta", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const { ai, turns } = steppedAi();
    // Azure simulado dentro del CLI: nada sale del equipo.
    const azureMode = process.env.LINKY_AZURE_MODE;
    process.env.LINKY_AZURE_MODE = "mock";
    cleanup.push(async () => {
      if (azureMode === undefined) delete process.env.LINKY_AZURE_MODE;
      else process.env.LINKY_AZURE_MODE = azureMode;
    });
    const a = await makeApp("sqlite", "single", { origins: new Set([ORIGIN, origin]), port }, FAST, true, {
      staticDir: dist,
      ai,
      // La dueña usaría su ~/.linky: en la prueba, una carpeta propia y vacía.
      workspaces: (base) => ({ ...base, forUser: (u) => ({ ...base.forUser(u), linkyDir: path.join(a.config.dataDir, "linky"), env: { ...base.forUser(u).env, LINKY_DATA_DIR: path.join(a.config.dataDir, "linky") } }) }),
    });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const me = await a.store.createUser("Jonathan Contreras", null, "owner");
    await a.store.updateUser(me.id, { onboarded: true });

    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1366, height: 900 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(origin);
    const box = page.getByLabel("Mensaje", { exact: true });
    await box.waitFor({ timeout: 30_000 });

    const step = async (n: number) => {
      await until(`paso ${n} del modelo`, () => turns.length >= n, 60_000);
      return turns[n - 1];
    };
    const ask = async (text: string) => {
      await box.fill(text);
      await box.press("Enter");
    };
    const lastHash = (prompt: string) => [...prompt.matchAll(/snapshotHash\\*":\s*\\*"([0-9a-f]{64})/g)].at(-1)![1];
    const task = (title: string, extra = {}) => ({ parent: 4100, title, description: "Se prepara el tablero de indicadores del área.", estimate: 2, date: "2026-12-03", tags: "Equipo Datos", ...extra });
    const write = async (n: number, input: object, intro: string) => {
      let t = await step(n);
      t.call("azure_task_preview", input);
      t.end();
      t = await step(n + 1);
      t.say(intro);
      t.call("azure_task_apply", { snapshot: lastHash(t.prompt) });
      t.end();
    };

    // El estilo de la Task se acuerda antes (como en el onboarding), para que la vista previa no traiga pendientes.
    await ask("Usa el estilo de mi equipo y crea la Task del tablero");
    const first = await step(1);
    first.call("azure_style", { kind: "task", title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo" });
    first.end();
    await write(2, task("Construir el tablero de indicadores - Datos"), "Creo la Task en planeación. ");
    const auto = page.locator(".approval").first();
    await auto.getByText("Aplicado sin preguntar · modo Normal").waitFor({ timeout: 60_000 });
    const afterAuto = await step(4);
    afterAuto.say("Listo: la Task quedó creada.");
    afterAuto.end();
    await page.getByText("Listo: la Task quedó creada.").waitFor();
    expect(await page.getByRole("button", { name: "Permitir", exact: true }).count()).toBe(0);
    await shot(page, "permisos-1-normal-aplica-lo-simple");

    await ask("Crea la de documentación y entrégala con 2 horas");
    await write(5, task("Documentar el tablero - Datos", { completed: 2, state: "entregado", evidence: "Documento publicado" }), "Esta entrega necesita tu permiso. ");
    const allow = page.getByRole("button", { name: "Permitir", exact: true });
    await allow.waitFor({ timeout: 60_000 });
    await page.getByText(/Espera tu permiso · Cambia el estado a/).waitFor();
    await sleep(400);
    await shot(page, "permisos-2-pide-permiso");

    // Con el permiso pendiente se puede hablar de otra cosa, y queda a la vista.
    await ask("¿Qué más me falta esta semana?");
    const other = await step(7);
    expect(other.prompt).toContain("Permisos pendientes en esta conversación");
    other.say("Te falta planear el viernes. Además, la entrega de «Documentar el tablero» espera tu permiso.");
    other.end();
    const chip = page.getByRole("button", { name: /Espera tu permiso: Registrar la Task en Azure/ });
    await chip.waitFor();
    await page.getByText("Te falta planear el viernes.").waitFor();
    await sleep(400);
    await shot(page, "permisos-3-recuerda-el-pendiente");
    await chip.click();
    await allow.click();
    await page.getByText("Permitido y aplicado").waitFor({ timeout: 60_000 });
    const done = await step(8);
    done.say("Quedó entregada.");
    done.end();
    await page.getByText("Quedó entregada.").waitFor();
    await chip.waitFor({ state: "detached" });

    // Acceso total: se elige al lado de donde se escribe, con confirmación, y deja de preguntar.
    await page.getByRole("button", { name: "Permisos: Normal" }).click();
    await sleep(300);
    await shot(page, "permisos-4-elegir-modo");
    await page.getByRole("menuitemradio", { name: /Acceso total/ }).click();
    await page.getByRole("button", { name: "Usar acceso total" }).click();
    await page.getByRole("button", { name: "Permisos: Acceso total" }).waitFor();
    expect((await a.store.userById(me.id))!.permissionMode).toBe("total");
    await ask("Crea la del manual y entrégala con 1 hora");
    await write(9, task("Escribir el manual del tablero - Datos", { completed: 1, state: "entregado", evidence: "Manual publicado" }), "La creo y la entrego. ");
    await page.getByText("Aplicado sin preguntar · modo Acceso total").waitFor({ timeout: 60_000 });
    const last = await step(11);
    last.say("Creada y entregada.");
    last.end();
    await page.getByText("Creada y entregada.").waitFor();
    expect(await allow.count()).toBe(0);
    await sleep(400);
    await shot(page, "permisos-5-acceso-total");
    expect(pageErrors).toEqual([]);
  }, 240_000);
});

describe("recordatorio del registro diario en la interfaz (navegador sin ventana)", () => {
  it("la franja aparece al entrar, el botón abre el chat con el pedido escrito y apagar los recordatorios la quita", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: dist });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "jonathan@ejemplo.com", "Jonathan Contreras");
    const me = (await a.store.userByEmail("jonathan@ejemplo.com"))!;
    await a.store.updateUser(me.id, { onboarded: true });
    await a.store.syncReminders(me.id, {
      pending: [
        { day: "2026-11-03", reasons: ["ripor"] },
        { day: "2026-11-04", reasons: ["ripor", "azure"] },
      ],
      resolve: true,
      runDay: "2026-11-04",
      checkedAt: Date.parse("2026-11-04T18:00:00-05:00"),
    });

    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    // El chat no se ejecuta: solo se mira el pedido que la interfaz envía.
    const sent: string[] = [];
    await page.route("**/api/chat", async (route) => {
      sent.push(String((route.request().postDataJSON() as { text?: string }).text));
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: 'data: {"type":"done"}\n\n' });
    });

    await page.goto(origin);
    await page.getByLabel("Correo").fill("jonathan@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();

    const banner = page.getByRole("status", { name: "Recordatorio del registro diario" });
    await banner.waitFor({ timeout: 30_000 });
    await banner.getByText("Te faltan 2 días por registrar este mes").waitFor();
    await banner.getByText("miércoles 4 de noviembre").waitFor();
    await shot(page, "recordatorio-1-franja");

    await banner.getByRole("button", { name: "Registrar con Linky" }).last().click();
    await until("el pedido del recordatorio", () => sent.length === 1, 30_000);
    expect(sent[0]).toBe("Registra mi jornada del miércoles 4 de noviembre (2026-11-04) en Ripor y Azure: revisa lo que hice ese día y prepara el registro para que lo apruebe.");

    await page.locator(".nav-btn", { hasText: "Recordatorios" }).click();
    const panel = page.getByRole("dialog", { name: "Recordatorios" });
    await panel.getByText("Días pendientes").waitFor();
    await sleep(600); // termina la animación de entrada de la hoja
    await shot(page, "recordatorio-2-panel");
    await panel.getByText("Avisarme si me falta registrar mi día").click();
    await until("recordatorios apagados", async () => !(await a.store.reminderPrefs(me.id)).enabled);
    expect(await a.store.reminders(me.id)).toEqual([]);
    await panel.getByRole("button", { name: "Cerrar" }).click();
    await banner.waitFor({ state: "detached", timeout: 10_000 });
    expect(pageErrors).toEqual([]);
  }, 180_000);
});
