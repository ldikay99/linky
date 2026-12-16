/**
 * Configuración inicial conversada y panel de conectores, en un Chrome o Edge sin ventana, con el servidor real en modo
 * multi, el CLI real y Azure, Ripor y Calendar simulados. La persona conecta Azure y solo confirma lo que Linky dedujo;
 * cierra a la mitad, vuelve a entrar y sigue donde iba. Sin Chrome ni Edge se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadProfile } from "../../agent/lib/profile/store.js";
import { loadRiporProfile } from "../../agent/lib/ripor/profileStore.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { ME, ORG, PROJECT, RIPOR_AREA, RIPOR_AUTH_COOKIE, RIPOR_TRANSPORT, riporCookieValue, riporRawReport, startFakeAzure, startFakeCalendar, startFakeRipor } from "./e2e/fakes.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const GUARD = pathToFileURL(path.join(HERE, "e2e", "net-guard.mjs")).href;
const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
const ymd = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;
let skipReason = "";

const newest = (dir: string): number =>
  readdirSync(dir).reduce((m, n) => {
    const s = statSync(path.join(dir, n));
    return Math.max(m, s.isDirectory() ? newest(path.join(dir, n)) : s.mtimeMs);
  }, 0);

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
  for (const channel of pw ? ["chrome", "msedge"] : []) {
    browser = await pw!.chromium.launch({ channel, headless: true }).catch(() => null);
    if (browser) break;
  }
  if (!browser) skipReason = "no hay Chrome ni Edge en este equipo";
  else dist = await compiledUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(async () => {
  await browser?.close();
  if (builtDir) await rm(builtDir, { recursive: true, force: true });
}, 120_000);

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

describe("configuración inicial conversada (navegador sin ventana)", () => {
  it("deduce de Azure, Ripor y Calendar, se retoma a la mitad y deja todo listo para registrar el día", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Configuración inicial: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const pat = `e2e${randomBytes(36).toString("base64url")}`;
    const cookie = riporCookieValue(randomBytes(8).toString("hex"));
    const azure = await startFakeAzure({ day: ymd(1), previousDay: ymd(2), pat });
    const ripor = await startFakeRipor({ cookie });
    ripor.reports.push(riporRawReport(1, ymd(3), 8.5, "Avance del tablero", `${ORG}/x`, RIPOR_TRANSPORT.formValue));
    const stamp = (d: string, h: string) => `${d.replace(/-/g, "")}T${h}0000Z`;
    const event = (uid: string, title: string, d: string) => ["BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${title}`, `DTSTART:${stamp(d, "14")}`, `DTEND:${stamp(d, "15")}`, "END:VEVENT"];
    const cal = await startFakeCalendar({
      key: randomBytes(16).toString("hex"),
      calendarId: ME.mail,
      ics: ["BEGIN:VCALENDAR", ...event("a", "Comité de datos", ymd(2)), ...event("b", "Comité de datos", ymd(9)), ...event("c", "Pausa activa", ymd(4)), "END:VCALENDAR"].join("\r\n"),
    });
    cleanup.push(() => azure.close(), () => ripor.close(), () => cal.close());
    const logs = await mkdtemp(path.join(tmpdir(), "linky-onb-"));
    cleanup.push(() => rm(logs, { recursive: true, force: true }));
    const netLog = path.join(logs, "red.jsonl");
    const net = { LINKY_TEST_NET_MAP: JSON.stringify({ "https://dev.azure.com": azure.url, "https://ripor.co": ripor.url, "https://calendar.google.com": cal.url }), LINKY_TEST_NET_LOG: netLog, NODE_OPTIONS: `--import=${GUARD}` };

    const free = createServer();
    await new Promise<void>((r) => free.listen(0, "127.0.0.1", r));
    const { port } = free.address() as { port: number };
    await new Promise<void>((r) => free.close(() => r()));
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, {
      staticDir: dist,
      workspaces: (base) => ({
        ...base,
        forUser(u) {
          const ws = base.forUser(u);
          Object.assign(ws.env, net);
          return ws;
        },
      }),
    });
    const admin = await bootstrapAdmin(a);
    const { user } = await addMember(a, admin, ME.mail, ME.displayName);
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const ws = a.workspaces.forUser((await a.store.userById(user.id))!);

    const errors: string[] = [];
    const enter = async (viewport = { width: 1280, height: 860 }) => {
      const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Correo").fill(ME.mail);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("button", { name: "Comenzar" }).click();
      return page;
    };
    const ask = (page: Page, title: string | RegExp) =>
      page.getByRole("heading", { level: 2, name: title }).waitFor({ timeout: 30_000 }).catch(async (e: Error) => {
        throw new Error(`${e.message}\nEn pantalla: ${(await page.locator("body").innerText()).slice(0, 600)}`);
      });
    const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first().click();

    const p = await enter();
    await ask(p, "Empecemos por tu Azure DevOps");
    await shot(p, "onb-1-azure");
    // Un token que Azure no acepta se dice ahí mismo y no queda conectado.
    await p.getByLabel("Organización", { exact: true }).fill(ORG);
    await p.getByLabel("Token personal (PAT)").fill("z".repeat(52));
    await press(p, "Conectar de forma segura");
    await p.getByText(/Azure no aceptó ese token/).waitFor();
    await p.getByLabel("Token personal (PAT)").fill(pat);
    await press(p, "Conectar de forma segura");

    await ask(p, `¿Trabajas en «${PROJECT}»?`);
    await shot(p, "onb-2-proyecto");
    await press(p, "Sí, ese es");
    await ask(p, "¿«LIDER DEMO» es la etiqueta de tu líder?");
    await press(p, "Sí, esa es");
    await ask(p, "¿A qué te dedicas?");
    expect(await p.getByLabel("En qué estás trabajando").inputValue()).toBe("Trabaja en: Tablero de solicitudes por canal.");
    await p.getByLabel("Tu trabajo").fill("Analista de datos");
    await shot(p, "onb-3-trabajo");
    await press(p, "Continuar");
    await ask(p, "¿Este es tu horario?");
    await p.context().close();

    // Vuelve después, en un celular: sigue en el horario y no repite lo respondido.
    const m = await enter({ width: 390, height: 844 });
    await ask(m, "¿Este es tu horario?");
    expect(await m.getByText("Analista de datos").isVisible()).toBe(true);
    await shot(m, "onb-4-celular");
    await press(m, "Sí, ese es");
    await ask(m, "Conecta tu Google");
    await m.context().close();
    const profile = (await loadProfile(ws.linkyDir))!;
    expect(profile.azure.project).toBe(PROJECT);
    expect(profile.responsibility.responsibleTag).toBe("LIDER DEMO");
    // Su rol es usuario: no crea HU ni cierra, y no se le pregunta.
    expect([profile.huCreation, profile.taskClose, profile.huClose]).toEqual(["leader_or_third_party_only", "leader_or_third_party", "leader_or_third_party"]);

    const q = await enter();
    await ask(q, "Conecta tu Google");
    await q.getByLabel("Dirección secreta de Calendar").fill(cal.address);
    await press(q, "Conectar Calendar");
    await ask(q, "Conecta Ripor para registrar tus horas");
    await q.getByLabel("Sesión de Ripor").fill(`cookie: ${RIPOR_AUTH_COOKIE}=${cookie}`);
    await press(q, "Conectar Ripor");
    await ask(q, "¿Registro tus horas igual que la última vez?");
    await shot(q, "onb-5-ripor");
    await press(q, "Sí, igual");
    await ask(q, "¿Cuáles de estos eventos son reuniones de trabajo?");
    expect(await q.getByText("· 2 veces").isVisible()).toBe(true);
    await q.getByRole("group", { name: "Comité de datos" }).getByRole("button", { name: "De trabajo" }).click();
    await q.getByRole("group", { name: "Pausa activa" }).getByRole("button", { name: "No cuenta" }).click();
    await q.waitForTimeout(1500);
    await shot(q, "onb-6-reuniones");
    await press(q, "Continuar");
    await ask(q, "¿Programas?");
    await press(q, "No");
    await ask(q, "Listo, ya puedo registrar tu día");
    await shot(q, "onb-7-listo");
    const r = (await loadRiporProfile(ws.linkyDir))!;
    expect([r.areaProject?.label, r.defaultTransport?.label]).toEqual([RIPOR_AREA.label, RIPOR_TRANSPORT.label]);
    const rules = JSON.parse(readFileSync(path.join(ws.linkyDir, "calendar.json"), "utf8")) as { meetings: string[]; ignore: string[] };
    expect([rules.meetings, rules.ignore]).toEqual([["comite de datos"], ["pausa activa"]]);

    // Conectores: cada uno con su cuenta y su última revisión; Ripor caído se dice sin dar la conexión por perdida.
    await press(q, "Ir al chat");
    await q.getByRole("button", { name: "Conectores" }).first().click();
    const panel = q.getByRole("dialog", { name: "Conectores" });
    const card = (name: string) => panel.locator(".conn", { has: q.locator(".conn__name", { hasText: new RegExp(`^${name}$`) }) });
    await card("Ripor").locator(".pill", { hasText: "Conectado" }).waitFor();
    await card("Azure DevOps").locator(".conn__head").click();
    await card("Azure DevOps").getByText(ME.displayName).first().waitFor();
    await shot(q, "conectores-1");
    await card("Azure DevOps").locator(".conn__head").click();
    ripor.down = "caido";
    await card("Ripor").locator(".conn__head").click();
    await card("Ripor").getByRole("button", { name: "Revisar" }).click();
    await card("Ripor").getByText(/Tu conexión sigue guardada/).waitFor();
    expect(await card("Azure DevOps").locator(".pill").innerText()).toBe("Conectado");
    await shot(q, "conectores-2-ripor-caido");
    ripor.down = undefined;
    await card("Ripor").getByRole("button", { name: "Revisar" }).click();
    await card("Ripor").locator(".pill", { hasText: "Conectado" }).waitFor();
    await card("Ripor").getByRole("button", { name: "Desconectar" }).click();
    await q.getByRole("alertdialog").or(q.getByRole("dialog", { name: "Desconectar Ripor" })).getByRole("button", { name: "Desconectar" }).click();
    await card("Ripor").getByText(/inicia sesión/).first().waitFor();

    expect(errors).toEqual([]);
    expect(azure.writes()).toEqual([]);
    expect(ripor.posts).toEqual([]);
    const blocked = (existsSync(netLog) ? readFileSync(netLog, "utf8").trim().split("\n").filter(Boolean) : []).map((l) => JSON.parse(l) as { kind: string }).filter((b) => b.kind !== "browser");
    expect(blocked).toEqual([]);
  }, 300_000);
});
