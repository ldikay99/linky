/**
 * «Puedo crear HU» desde la interfaz compilada, en un Chrome o Edge sin ventana y con el servidor real: la persona lo
 * activa desde el candado de «HU» del módulo de Azure (Azure lo permite) y otra ve por qué no (Azure lo niega); por chat
 * con la herramienta; el admin en Personas y el líder a su equipo; y el nodo «Crear una HU» de las automatizaciones pierde
 * el candado. El modelo es simulado y Azure es el doble del CLI: nada llama a un servicio real. Sin Chrome ni Edge se
 * salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import type { Page } from "playwright-core";
import type { Ai } from "../server/ai/providers.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { choose, freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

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

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const calls = (...c: Array<[string, string, unknown]>) => [...c.map(([id, toolName, input]) => ({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) })), finish("tool-calls")];
const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];

describe("«Puedo crear HU» desde la interfaz (navegador sin ventana)", () => {
  it("activarlo en Azure (sí y no), por chat, el admin en Personas, el líder a su equipo y el nodo sin candado", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  «Puedo crear HU» en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const script: unknown[][] = [];
    let n = 0;
    const model = new MockLanguageModelV4({
      doStream: async () =>
        ({
          stream: new ReadableStream({
            start(c) {
              for (const p of script[Math.min(n++, script.length - 1)] ?? say("Listo.")) c.enqueue(p);
              c.close();
            },
          }),
        }) as never,
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
    // A quien está aquí, Azure le niega crear HU.
    const denied = new Set<string>();
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, {
      staticDir: ui!.dist,
      ai,
      workspaces: (base) => ({
        ...base,
        forUser: (u) => {
          const ws = base.forUser(u);
          return Object.assign(ws, { env: { ...ws.env, LINKY_AZURE_MODE: "mock", ...(denied.has(u.id) ? { LINKY_AZURE_MOCK_HU: "denegado" } : {}) } });
        },
      }),
    });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const camila = await addMember(a, admin, "camila.restrepo@ejemplo.com", "Camila Restrepo", "203.0.113.51", { role: "lider", teamTag: "CAMILA RESTREPO" });
    const jonathan = await addMember(a, admin, "jonathan.contreras@ejemplo.com", "Jonathan Contreras", "203.0.113.52", { leaderId: camila.user.id });
    const luis = await addMember(a, admin, "luis.gomez@ejemplo.com", "Luis Gómez", "203.0.113.53", { leaderId: camila.user.id });
    const ana = await addMember(a, admin, "ana.perez@ejemplo.com", "Ana Pérez", "203.0.113.54", { leaderId: camila.user.id });
    const eva = await addMember(a, admin, "eva.ruiz@ejemplo.com", "Eva Ruiz", "203.0.113.55");
    for (const m of [camila, jonathan, luis, ana, eva]) {
      await a.store.updateUser(m.user.id, { onboarded: true });
      await a.store.forgetDevices(m.user.id);
    }
    const adminId = (await a.store.userByEmail("admin@empresa.co"))!.id;
    await a.store.updateUser(adminId, { onboarded: true });
    await a.store.forgetDevices(adminId);
    denied.add(luis.user.id);

    const errors: string[] = [];
    const enter = async (email: string, before?: (page: Page) => Promise<void>) => {
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
      cleanup.push(() => context.close());
      const page: Page = await context.newPage();
      page.setDefaultTimeout(120_000);
      page.on("pageerror", (e) => errors.push(e.message));
      await before?.(page);
      await page.goto(origin);
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      return page;
    };
    const openAzure = async (page: Page) => {
      await page.getByRole("button", { name: "Azure" }).first().click();
      const panel = page.getByRole("dialog", { name: "Azure", exact: true });
      // El doble de Azure tiene su sprint ya cerrado: se elige.
      const sprint = panel.getByRole("combobox", { name: "Sprint", exact: true });
      await sprint.waitFor();
      if (!(await sprint.innerText()).includes("Sprint 12")) await choose(sprint, /^Sprint 12/);
      await panel.getByText("Tablero de seguimiento de solicitudes por canal").first().waitFor();
      return panel;
    };
    const quiet = (page: Page) => page.locator(".toast").first().waitFor({ state: "detached" }).catch(() => undefined);

    // 1. Desde el candado de «HU» en el módulo de Azure: Azure lo permite sin crear nada y queda activo.
    const me = await enter("jonathan.contreras@ejemplo.com");
    let panel = await openAzure(me);
    await panel.getByRole("button", { name: "HU", exact: true }).click();
    const lock = panel.getByRole("region", { name: "Crear una HU" });
    await lock.getByRole("button", { name: "Yo puedo crear HU en este proyecto" }).waitFor();
    await shot(me, "1a-web-candado-de-hu");
    await lock.getByRole("button", { name: "Yo puedo crear HU en este proyecto" }).click();
    // Activo: el aviso lo confirma y «HU» pierde el candado.
    await me.locator(".toast", { hasText: "«Puedo crear HU» activo en Proyecto Demo." }).waitFor();
    await lock.waitFor({ state: "detached" });
    expect(await panel.getByRole("button", { name: "HU", exact: true }).locator(".icon, svg").count()).toBeGreaterThan(0);
    await shot(me, "1b-web-activado-azure-lo-permite");
    expect(await a.store.userById(jonathan.user.id).then((u) => u!.huProjects)).toMatchObject([{ proyecto: "Proyecto Demo", estado: "activo" }]);

    // 2. A quien Azure se lo niega: no se activa, dice por qué y ofrece pedírsela al líder.
    const other = await enter("luis.gomez@ejemplo.com");
    panel = await openAzure(other);
    await panel.getByRole("button", { name: "HU", exact: true }).click();
    const lock2 = panel.getByRole("region", { name: "Crear una HU" });
    await lock2.getByRole("button", { name: "Yo puedo crear HU en este proyecto" }).click();
    await lock2.locator(".hu-outcome").waitFor();
    expect(await lock2.locator(".hu-outcome").innerText()).toMatch(/No se activó: Azure no deja crear HU en este proyecto con ese usuario.*Pedírsela a mi líder/s);
    await quiet(other);
    await shot(other, "2-web-azure-lo-niega");
    expect((await a.store.userById(luis.user.id))!.huProjects).toEqual([]);

    // 3. El nodo «Crear una HU»: con candado y el botón para activarlo; por chat se activa y el nodo queda libre.
    const anaPage = await enter("ana.perez@ejemplo.com");
    const openAutomations = async () => {
      await anaPage.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
      const main = anaPage.getByRole("main");
      await main.getByRole("group", { name: "Para ti" }).waitFor();
      await main.getByRole("button", { name: "Nueva automatización" }).click();
      const catalog = main.getByRole("region", { name: "Catálogo de nodos" });
      await catalog.getByRole("group", { name: "Azure" }).waitFor();
      return { main, catalog };
    };
    let { main, catalog } = await openAutomations();
    await catalog.getByRole("button", { name: /^Crear una HU \(bloqueado/ }).click({ force: true });
    await main.getByRole("button", { name: "Yo puedo crear HU en este proyecto" }).waitFor();
    await shot(anaPage, "3-nodo-crear-hu-con-candado");

    script.push(
      calls(["h1", "azure_hu_permission", { action: "activar" }]),
      say("Listo: «Puedo crear HU» quedó activo en Proyecto Demo. Lo comprobé en Azure con tu token y no se creó nada. Desde ahora creas y clonas tus HU ahí, siempre con vista previa y tu permiso."),
    );
    await anaPage.goto(origin);
    await anaPage.getByRole("textbox", { name: "Mensaje" }).fill("Yo puedo crear mis HU en este proyecto, actívamelo.");
    await anaPage.getByRole("button", { name: "Enviar" }).click();
    await anaPage.getByText("quedó activo en Proyecto Demo").waitFor();
    expect((await a.store.userById(ana.user.id))!.huProjects).toMatchObject([{ proyecto: "Proyecto Demo", estado: "activo" }]);
    await quiet(anaPage);
    await shot(anaPage, "4-chat-activado");

    await anaPage.reload();
    await anaPage.getByRole("textbox", { name: "Mensaje" }).waitFor();
    ({ main, catalog } = await openAutomations());
    const node = catalog.getByRole("button", { name: /^Crear una HU/ });
    expect(await node.getAttribute("aria-disabled")).toBeNull();
    expect(await catalog.getByRole("button", { name: /^Clonar la HU a otro sprint/ }).getAttribute("aria-disabled")).toBeNull();
    await node.click();
    await main.locator(".flow-inspector").waitFor();
    await shot(anaPage, "5-nodo-crear-hu-sin-candado");

    // 4. El admin, en Personas: se lo activa a una persona (con el token de ella; Azure lo permite).
    const adminPage = await enter("admin@empresa.co");
    await adminPage.locator("button.user-btn").click();
    await adminPage.getByRole("menuitem", { name: "Personas" }).click();
    const people = adminPage.getByRole("dialog", { name: "Personas" });
    const evaHu = people.getByLabel("Puede crear HU: Eva Ruiz");
    await evaHu.getByRole("button", { name: "Activar a Eva Ruiz" }).click();
    await choose(evaHu.getByRole("combobox", { name: "Proyecto de Azure" }), "Proyecto Demo");
    await evaHu.getByRole("button", { name: "Comprobar en Azure" }).click();
    await evaHu.getByText("Activo", { exact: false }).first().waitFor();
    await evaHu.locator(".hu-grants").waitFor();
    await evaHu.scrollIntoViewIfNeeded();
    await quiet(adminPage);
    await shot(adminPage, "6-admin-en-personas");
    expect((await a.store.userById(eva.user.id))!.huProjects).toMatchObject([{ proyecto: "Proyecto Demo", estado: "activo", por: expect.any(String) }]);

    // 5. La líder, a su equipo (Conectores › Azure DevOps › Tu equipo): ve quién lo tiene y se lo activa a Luis... que Azure niega.
    // El doble del CLI no guarda organizaciones: el conector se muestra conectado para llegar a sus ajustes.
    const lead = await enter("camila.restrepo@ejemplo.com", (page) =>
      page.route(/\/api\/connectors(\/azure)?(\?.*)?$/, async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as { connectors?: Array<Record<string, unknown>> } & Record<string, unknown>;
        const fix = (c: Record<string, unknown>) => (c.id === "azure" ? { ...c, state: "connected", hasOrg: true, profileDone: true, details: ["Conectado a EjemploOrg como principal"], orgs: [{ organizationUrl: "https://dev.azure.com/EjemploOrg", name: "EjemploOrg", primary: true, state: "connected" }] } : c);
        await route.fulfill({ response: res, json: body.connectors ? { ...body, connectors: body.connectors.map(fix) } : fix(body) });
      }),
    );
    await lead.getByRole("button", { name: "Conectores" }).first().click();
    const az = lead.locator(".conn", { has: lead.locator(".conn__name", { hasText: /^Azure DevOps$/ }) });
    await az.locator(".pill").waitFor();
    if ((await az.locator(".conn__head").getAttribute("aria-expanded")) !== "true") await az.locator(".conn__head").click();
    const team = az.locator(".hu-team");
    await team.getByText("Jonathan Contreras", { exact: true }).waitFor();
    const luisHu = team.getByLabel("Puede crear HU: Luis Gómez");
    await luisHu.getByRole("button", { name: "Activar a Luis Gómez" }).click();
    await choose(luisHu.getByRole("combobox", { name: "Proyecto de Azure" }), "Proyecto Demo");
    await luisHu.getByRole("button", { name: "Comprobar en Azure" }).click();
    await luisHu.locator(".hu-outcome").waitFor();
    await team.scrollIntoViewIfNeeded();
    await quiet(lead);
    await shot(lead, "7-lider-a-su-equipo");
    await lead.unrouteAll({ behavior: "ignoreErrors" });

    expect(errors).toEqual([]);
  }, 600_000);
});
