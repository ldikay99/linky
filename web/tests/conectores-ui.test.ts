/**
 * De una cuenta nueva a todo conectado, en un Chrome o Edge sin ventana, con el servidor real en modo multi, el CLI real y
 * Azure, Ripor y Calendar simulados. La persona entra directo al chat, conecta en Conectores y no responde nada: su proyecto
 * y lo demás salen de lo conectado, y en cada tarjeta lo ve y lo corrige. Sin Chrome ni Edge se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadProfile } from "../../agent/lib/profile/store.js";
import { loadRiporProfile } from "../../agent/lib/ripor/profileStore.js";
import { cli } from "../server/linky/workspace.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { ME, ORG, PROJECT, RIPOR_AREA, RIPOR_AUTH_COOKIE, RIPOR_TRANSPORT, riporCookieValue, riporRawReport, startFakeAzure, startFakeCalendar, startFakeRipor } from "./e2e/fakes.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const ymd = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(() => ui?.close(), 120_000);

describe("conectar desde cero (navegador sin ventana)", () => {
  it("entra al chat, conecta, y el perfil y Ripor quedan armados solos; se corrigen en su tarjeta", async (ctx) => {
    if (!ui) {
      process.stdout.write(`\n  Conectores: prueba saltada (no hay Chrome ni Edge en este equipo).\n`);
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
    const logs = await mkdtemp(path.join(tmpdir(), "linky-conectores-"));
    cleanup.push(() => rm(logs, { recursive: true, force: true }));
    const netLog = path.join(logs, "red.jsonl");
    const net = { LINKY_TEST_NET_MAP: JSON.stringify({ "https://dev.azure.com": azure.url, "https://ripor.co": ripor.url, "https://calendar.google.com": cal.url }), LINKY_TEST_NET_LOG: netLog, NODE_OPTIONS: `--import=${GUARD}` };

    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, {
      staticDir: ui!.dist,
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
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(120_000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Correo").fill(ME.mail);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      return page;
    };
    const openPanel = async (page: Page) => {
      await page.getByRole("button", { name: "Conectores" }).first().click();
      const panel = page.getByRole("dialog", { name: "Conectores" });
      return (name: string) => panel.locator(".conn", { has: page.locator(".conn__name", { hasText: new RegExp(`^${name}$`) }) });
    };
    const choose = async (page: Page, field: Locator, option: string) => {
      await field.click();
      await page.getByRole("option", { name: option }).first().click();
    };

    // Cuenta nueva: el chat, sin bienvenida ni preguntas.
    const q = await enter();
    await q.locator("textarea").first().waitFor();
    expect(await q.getByText(/Configuración inicial|Comenzar/).count()).toBe(0);
    await shot(q, "inicio-1-chat");

    const card = await openPanel(q);
    const azureCard = card("Azure DevOps");
    // Un token que Azure no acepta se dice ahí mismo y no queda conectado.
    await azureCard.getByLabel("Organización", { exact: true }).fill(ORG);
    await azureCard.getByLabel("Token personal (PAT)").fill("z".repeat(52));
    await azureCard.getByRole("button", { name: "Conectar de forma segura" }).click();
    await q.getByText(/Azure no aceptó ese token/).first().waitFor();
    await azureCard.getByLabel("Token personal (PAT)").fill(pat);
    await azureCard.getByRole("button", { name: "Conectar de forma segura" }).click();
    await azureCard.locator(".pill", { hasText: "Conectado" }).waitFor();
    await a.connectors.settled();
    expect(await loadProfile(ws.linkyDir)).toMatchObject({ azure: { project: PROJECT }, responsibility: { responsibleTag: "LIDER DEMO", assignedDisplayName: ME.displayName } });

    // Ve lo que se dedujo y corrige solo lo suyo.
    await azureCard.getByRole("button", { name: "Ver tu proyecto, etiqueta y horario" }).click();
    await azureCard.getByLabel("A qué te dedicas (opcional)").fill("Analista de datos");
    expect(await azureCard.getByLabel("De qué trata tu trabajo").inputValue()).toMatch(/Tablero de solicitudes por canal/);
    expect(await azureCard.getByLabel("Proyecto principal").innerText()).toContain(PROJECT);
    await shot(q, "inicio-2-perfil");
    await azureCard.getByRole("button", { name: "Guardar cambios" }).click();
    await q.getByText("Guardado.").first().waitFor();
    expect(await loadProfile(ws.linkyDir)).toMatchObject({ workContext: { occupation: "Analista de datos" }, manual: ["ocupacion"] });
    await azureCard.locator(".conn__head").click();

    await card("Google").getByLabel("Dirección secreta de Calendar").fill(cal.address);
    await card("Google").getByRole("button", { name: "Conectar Calendar" }).click();
    await card("Google").getByRole("button", { name: "Elegir tus reuniones de trabajo" }).click();
    await card("Google").getByText("· 2 veces").waitFor();
    await card("Google").getByRole("group", { name: "Comité de datos" }).getByRole("button", { name: "De trabajo" }).click();
    await card("Google").getByRole("group", { name: "Pausa activa" }).getByRole("button", { name: "No cuenta" }).click();
    await q.waitForTimeout(2500);
    await shot(q, "inicio-3-reuniones");
    const rules = JSON.parse(readFileSync(path.join(ws.linkyDir, "calendar.json"), "utf8")) as { meetings: string[]; ignore: string[] };
    expect([rules.meetings, rules.ignore]).toEqual([["comite de datos"], ["pausa activa"]]);
    await card("Google").locator(".conn__head").click();

    // Ripor: con iniciar sesión basta; el proyecto, la tarea y el transporte son los de su último día reportado.
    await card("Ripor").getByText("No puedo usar la barra de favoritos").click();
    await card("Ripor").getByLabel("Sesión de Ripor").fill(`cookie: ${RIPOR_AUTH_COOKIE}=${cookie}`);
    await card("Ripor").getByRole("button", { name: "Conectar con lo pegado" }).click();
    await card("Ripor").locator(".pill", { hasText: "Conectado" }).waitFor();
    await a.connectors.settled();
    const r = (await loadRiporProfile(ws.linkyDir))!;
    expect([r.areaProject?.label, r.defaultTransport?.label]).toEqual([RIPOR_AREA.label, RIPOR_TRANSPORT.label]);
    await card("Ripor").getByRole("button", { name: /Ver con qué proyecto/ }).click();
    expect(await card("Ripor").getByLabel("Proyecto de área").innerText()).toContain(RIPOR_AREA.label);
    await choose(q, card("Ripor").getByLabel("Transporte"), "Bicicleta");
    await card("Ripor").getByRole("button", { name: "Guardar", exact: true }).click();
    await expect.poll(async () => (await loadRiporProfile(ws.linkyDir))?.defaultTransport?.label, { timeout: 60_000 }).toMatch(/Bicicleta/);
    await shot(q, "inicio-4-ripor");
    await card("Ripor").locator(".conn__head").click();

    // En un celular, lo mismo.
    const m = await enter({ width: 390, height: 844 });
    await m.getByRole("button", { name: "Abrir barra lateral" }).click();
    const small = await openPanel(m);
    await small("Azure DevOps").locator(".conn__head").click();
    await small("Azure DevOps").getByRole("button", { name: "Ver tu proyecto, etiqueta y horario" }).click();
    await small("Azure DevOps").getByLabel("Lunes a jueves: desde").waitFor();
    await shot(m, "inicio-5-celular");
    await m.context().close();

    // Conectores: cada uno con su cuenta y su última revisión; Ripor caído se dice sin dar la conexión por perdida.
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
    await card("Ripor").getByText(/inicia sesión en Ripor/).first().waitFor();

    // Desconectar Azure deja a Linky sin el token: no queda ninguna copia con la que seguir leyendo.
    await card("Azure DevOps").locator(".conn__head").click();
    await card("Azure DevOps").getByRole("button", { name: "Desconectar" }).click();
    await q.getByRole("alertdialog").or(q.getByRole("dialog", { name: /Desconectar OrgPrueba/ })).getByRole("button", { name: "Desconectar" }).click();
    await card("Azure DevOps").locator(".pill", { hasText: "Sin conectar" }).waitFor();
    const seen = azure.hits.length;
    expect((await cli(ws, ["azure", "hus"])).ok).toBe(false);
    expect(azure.hits).toHaveLength(seen);

    expect(errors).toEqual([]);
    expect(azure.writes()).toEqual([]);
    expect(ripor.posts).toEqual([]);
    const blocked = (existsSync(netLog) ? readFileSync(netLog, "utf8").trim().split("\n").filter(Boolean) : []).map((l) => JSON.parse(l) as { kind: string }).filter((b) => b.kind !== "browser");
    expect(blocked).toEqual([]);
  }, 600_000);
});
