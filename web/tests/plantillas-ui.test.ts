/**
 * Plantillas de automatización desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real del área,
 * Azure simulado y un modelo simulado: «Usar» abre el editor lleno y al guardar queda la automatización; una propia se guarda, se comparte y se duplica; la
 * persona del equipo ve la del líder y la usa sin poder cambiarla; desde el chat también. Sin Chrome ni Edge se salta. Con
 * LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { MockLanguageModelV4 } from "ai/test";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { revisor } from "./revisor.js";
import { closeTestStores } from "./stores.js";

let ui: Ui | null = null;
let prevMode: string | undefined;

beforeAll(async () => {
  prevMode = process.env.LINKY_AZURE_MODE;
  process.env.LINKY_AZURE_MODE = "mock";
  ui = await openUi();
}, 300_000);

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});

afterAll(async () => {
  await ui?.close();
  if (prevMode === undefined) delete process.env.LINKY_AZURE_MODE;
  else process.env.LINKY_AZURE_MODE = prevMode;
}, 120_000);

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const calls = (...c: Array<[string, string, unknown]>) => [...c.map(([id, toolName, input]) => ({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) })), finish("tool-calls")];
const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];

describe("plantillas de automatización (navegador sin ventana)", () => {
  it("«Usar» abre el editor lleno y al guardar queda la automatización; la propia se guarda, se comparte y se duplica; el equipo la usa sin cambiarla; y desde el chat", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Plantillas en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const script: Array<unknown[] | ((seen: string) => unknown[])> = [];
    let n = 0;
    const model = new MockLanguageModelV4({
      // La revisión de lo que sale la contesta el revisor simulado: lo de las pruebas está bien.
      doGenerate: revisor(),
      doStream: async (opts: { prompt: unknown }) =>
        ({
          stream: new ReadableStream({
            start(c) {
              const r = script[Math.min(n++, script.length - 1)];
              for (const p of typeof r === "function" ? r(JSON.stringify(opts.prompt)) : r) c.enqueue(p);
              c.close();
            },
          }),
        }) as never,
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, ai });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const camila = await addMember(a, admin, "responsable.demo@ejemplo.com", "Camila Restrepo", "203.0.113.41", { role: "lider", teamTag: "CAMILA RESTREPO" });
    const jonathan = await addMember(a, admin, "persona.demo@ejemplo.com", "Jonathan Contreras", "203.0.113.42", { leaderId: camila.user.id });
    for (const m of [camila, jonathan]) {
      await a.store.updateUser(m.user.id, { onboarded: true });
      await a.store.forgetDevices(m.user.id);
    }
    const errors: string[] = [];
    const enter = async (email: string) => {
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 1000 } });
      cleanup.push(() => context.close());
      const page: Page = await context.newPage();
      page.setDefaultTimeout(120_000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
      // Las automatizaciones son páginas: la lista y el editor, sin nada encima.
      const panel = page.getByRole("main");
      await panel.getByRole("group", { name: "Para ti" }).waitFor();
      return { page, panel };
    };

    // 1. La líder ve las de fábrica, cada una con «Usar» a la vista; no tienen Editar ni Borrar.
    const lead = await enter("responsable.demo@ejemplo.com");
    // Agrupadas por rol («Para ti», «Para líder»); cada una dice de dónde viene: de fábrica, tuya o de tu líder.
    const factory = lead.panel.getByRole("region", { name: "Plantillas" }).locator(".auto--template:has(.is-fabrica)");
    await factory.getByRole("button", { name: "Usar Atender solicitudes de mi equipo" }).waitFor();
    await factory.getByRole("button", { name: "Más acciones de la plantilla Recordarme entregar" }).click();
    expect(await lead.page.getByRole("menuitem").allInnerTexts()).toEqual(["Duplicar"]);
    await lead.page.keyboard.press("Escape");
    await factory.first().scrollIntoViewIfNeeded();
    await shot(lead.page, "linky-plantillas-1-de-fabrica");

    // 2. «Usar» abre el editor lleno con la plantilla: se revisa, se cambia si se quiere y se guarda.
    await factory.getByRole("button", { name: "Usar Recordarme entregar" }).click();
    await lead.page.getByRole("main", { name: "Editor de automatización" }).waitFor();
    expect(new URL(lead.page.url()).pathname).toBe("/automatizaciones/nueva");
    await lead.panel.getByText("Desde la plantilla «Recordarme entregar»").waitFor();
    expect(await lead.panel.getByLabel("Texto del aviso").inputValue()).toMatch(/sube la evidencia/);
    await lead.panel.getByRole("button", { name: "Ajustes del flujo" }).click();
    expect(await lead.panel.locator(".flow-sentence").innerText()).toMatch(/^De lunes a viernes a las 17:00, menos festivos → Recordarte: Revisa las Tasks/);
    // Aún no se crea nada: queda al guardar.
    expect(await a.store.automations(camila.user.id)).toEqual([]);
    await shot(lead.page, "linky-plantillas-2-usar-abre-el-editor");
    await lead.panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await lead.panel.getByRole("button", { name: "Guardado" }).waitFor();
    await lead.panel.getByRole("button", { name: "Automatizaciones" }).click();
    const made = lead.panel.locator(".auto:not(.auto--template)", { hasText: "Recordarme entregar" });
    await made.getByText(/Próxima:/).waitFor();
    await lead.panel.locator(".auto--template:has(.is-fabrica)", { hasText: "Recordarme entregar" }).getByText("Ya la usas").waitFor();
    await made.scrollIntoViewIfNeeded();
    await lead.page.locator(".toast").first().waitFor({ state: "detached" });
    await shot(lead.page, "linky-plantillas-2-guardada");

    // 3. Guardarla como plantilla propia y compartirla con su equipo.
    await made.getByRole("button", { name: /Más acciones de Recordarme entregar/ }).click();
    await lead.page.getByRole("menuitem", { name: "Guardar como plantilla" }).click();
    const own = lead.panel.locator(".auto--template:has(.is-mia)", { hasText: "Recordarme entregar" });
    await own.waitFor();
    await own.getByRole("button", { name: /Más acciones de la plantilla/ }).click();
    expect(await lead.page.getByRole("menuitem").allInnerTexts()).toEqual(["Duplicar", "Editar", "Compartir con mi equipo", "Borrar"]);
    await lead.page.getByRole("menuitem", { name: "Compartir con mi equipo" }).click();
    await own.getByText("Compartida con tu equipo").waitFor();
    await own.scrollIntoViewIfNeeded();
    await lead.page.locator(".toast").first().waitFor({ state: "detached" });
    await shot(lead.page, "linky-plantillas-3-propia-compartida");

    // 4. Duplicar una de fábrica para hacer la suya: se abre el editor de la plantilla, con su descripción.
    await factory.getByRole("button", { name: "Más acciones de la plantilla Recordarme registrar el día" }).click();
    await lead.page.getByRole("menuitem", { name: "Duplicar" }).click();
    await lead.panel.locator(".flow-top .tag", { hasText: "Plantilla" }).waitFor();
    expect(new URL(lead.page.url()).pathname).toBe("/automatizaciones/plantillas/nueva");
    // Abre en su único paso; el nombre va en la barra de arriba y la descripción en los ajustes del flujo.
    await lead.panel.getByLabel("Texto del aviso").fill("Registra tu día en Ripor y deja tus Tasks al día antes de salir.");
    await lead.panel.locator(".flow-inspector").getByRole("button", { name: "Cerrar la configuración" }).click();
    await lead.panel.getByLabel("Nombre de la plantilla").fill("Registrar el día del equipo");
    await lead.panel.getByRole("button", { name: "Ajustes del flujo" }).click();
    await lead.panel.getByLabel("Descripción").fill("A las 17:30, Ripor y Azure al día.");
    await lead.panel.getByLabel("Descripción").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await lead.page.locator(".toast").first().waitFor({ state: "detached" });
    await shot(lead.page, "linky-plantillas-4-editor-de-plantilla");
    await lead.panel.getByRole("button", { name: "Guardar plantilla" }).click();
    await lead.panel.locator(".auto--template:has(.is-mia)").getByText("Registrar el día del equipo").waitFor();

    // 5. La persona del equipo ve la de su líder: la usa o la duplica, no la cambia.
    const member = await enter("persona.demo@ejemplo.com");
    const shared = member.panel.locator(".auto--template:has(.is-compartida)", { hasText: "Recordarme entregar" });
    await shared.getByText("De Camila Restrepo").waitFor();
    expect(await member.panel.getByText("Registrar el día del equipo").count()).toBe(0);
    await shared.getByRole("button", { name: /Más acciones de la plantilla/ }).click();
    expect(await member.page.getByRole("menuitem").allInnerTexts()).toEqual(["Duplicar"]);
    await member.page.keyboard.press("Escape");
    await shared.getByRole("button", { name: "Usar Recordarme entregar" }).click();
    await member.panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await member.panel.getByRole("button", { name: "Guardado" }).waitFor();
    await member.panel.getByRole("button", { name: "Automatizaciones" }).click();
    await member.panel.locator(".auto:not(.auto--template)", { hasText: "Recordarme entregar" }).getByText(/Próxima:/).waitFor();
    await shared.scrollIntoViewIfNeeded();
    await member.page.locator(".toast").first().waitFor({ state: "detached" });
    await shot(member.page, "linky-plantillas-5-la-del-lider");
    expect((await a.store.automations(jonathan.user.id)).map((x) => x.body.nombre)).toEqual(["Recordarme entregar"]);

    // 6. Una que corre una vez y ya pasó: «Usar» abre el editor con el día marcado como faltante.
    await a.store.addTemplate(jonathan.user.id, { titulo: "Entregar el informe", texto: "Un aviso para el día de la entrega.", icono: "bell", draft: { nombre: "Entregar el informe", cuando: { tipo: "una_vez", dia: "2025-03-03", hora: "09:00" }, hacer: { tipo: "recordar", texto: "Entrega el informe." }, activa: true, sinPreguntar: false, desde: null, hasta: null }, compartida: false });
    // Al volver a la página, lee las plantillas de nuevo.
    await member.page.locator(".nav-btn--primary").click();
    await member.page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
    const once = member.panel.locator(".auto--template:has(.is-mia)", { hasText: "Entregar el informe" });
    await once.getByRole("button", { name: "Usar Entregar el informe" }).click();
    await member.panel.getByText("Falta elegir el día en que corre.").waitFor();
    await member.panel.locator(".flow-inspector").getByText("Elige un día.").waitFor();
    await member.page.locator(".toast").first().waitFor({ state: "detached" }).catch(() => undefined);
    await shot(member.page, "linky-plantillas-6-falta-el-dia");
    await member.panel.getByLabel("Día", { exact: true }).fill("2031-03-05");
    await member.panel.getByLabel("Hora", { exact: true }).fill("10:00");
    await member.panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await member.panel.getByRole("button", { name: "Guardado" }).waitFor();
    await member.panel.getByRole("button", { name: "Automatizaciones" }).click();
    await member.panel.locator(".auto:not(.auto--template)", { hasText: "Entregar el informe" }).waitFor();
    expect((await a.store.automations(jonathan.user.id)).find((x) => x.body.nombre === "Entregar el informe")?.body.cuando).toMatchObject({ dia: "2031-03-05", hora: "10:00" });
    await member.page.locator(".nav-btn--primary").click();

    // 7. Desde el chat: ve las plantillas y crea con una (sin tarjeta: no escribe en Azure sin preguntar).
    script.push(calls(["h1", "herramientas_buscar", { necesidad: "usar una plantilla de automatización", nombres: ["plantillas", "plantilla_usar"] }]), calls(["l1", "plantillas", {}]), calls(["u1", "plantilla_usar", { id: "fabrica:registrar" }]), say("Listo: «Recordarme registrar el día» quedó activa de lunes a viernes a las 17:30."));
    await member.page.getByRole("textbox", { name: "Mensaje" }).fill("Usa la plantilla para recordarme registrar el día.");
    await member.page.getByRole("button", { name: "Enviar" }).click();
    await member.page.getByText("quedó activa de lunes a viernes a las 17:30").waitFor();
    expect((await a.store.automations(jonathan.user.id)).map((x) => x.body.nombre)).toContain("Recordarme registrar el día");
    await member.page.locator(".toast").first().waitFor({ state: "detached" });
    await shot(member.page, "linky-plantillas-7-desde-el-chat");
    expect(errors).toEqual([]);
  }, 400_000);
});
