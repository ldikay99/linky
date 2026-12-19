/**
 * El constructor de automatizaciones desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real del
 * área, Azure simulado y un modelo simulado: «Usar» una plantilla abre el flujo lleno; se arma un flujo de varios pasos desde
 * el catálogo (Cuando → Si → Entonces 1, 2, 3), se reordena, se ve en una frase y en tarjetas, «Ver qué haría ahora» muestra
 * la vista previa real sin escribir nada, y desde el chat se crea otra con el mismo modelo de pasos. Sin Chrome ni Edge se
 * salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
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

describe("constructor de automatizaciones (navegador sin ventana)", () => {
  it("plantilla abierta en el flujo, varios pasos desde el catálogo, ver qué haría ahora y una creada desde el chat", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Constructor en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const script: unknown[][] = [];
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: revisor(),
      doStream: async () =>
        ({
          stream: new ReadableStream({
            start(c) {
              for (const p of script[Math.min(n++, script.length - 1)]) c.enqueue(p);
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
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 1100 } });
      cleanup.push(() => context.close());
      const page: Page = await context.newPage();
      page.setDefaultTimeout(120_000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      return page;
    };
    const openPanel = async (page: Page) => {
      await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
      const panel = page.getByRole("dialog", { name: "Automatizaciones" });
      await panel.getByRole("group", { name: "De fábrica" }).waitFor();
      return panel;
    };
    const quiet = (page: Page) => page.locator(".toast").first().waitFor({ state: "detached" }).catch(() => undefined);

    // 1. «Usar» una plantilla de Azure abre el flujo lleno, en tarjetas: Cuando → Si → Entonces 1 → Entonces 2.
    const lead = await enter("responsable.demo@ejemplo.com");
    let panel = await openPanel(lead);
    await panel.getByRole("button", { name: "Usar Entregar las Tasks del día con aviso" }).click();
    const flow = panel.getByRole("list", { name: "Pasos del flujo" });
    await flow.getByRole("button", { name: /^Entonces 2:/ }).waitFor();
    expect(await panel.locator(".flow-sentence").innerText()).toMatch(/^De lunes a viernes a las 17:30, menos festivos, tus Tasks en curso con entrega ese día → Entregarlas con la evidencia «Artefactos: su título» y recordarte/);
    await panel.getByText("Desde la plantilla «Entregar las Tasks del día con aviso»").scrollIntoViewIfNeeded();
    await shot(lead, "linky-constructor-1-usar-abre-el-flujo");
    await panel.getByRole("button", { name: "Cancelar" }).click();

    // 2. Uno nuevo desde el catálogo: empieza por el Cuando y el catálogo de acciones, por grupos y con lo que hace cada una.
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    const catalog = panel.getByRole("region", { name: "Catálogo de acciones" });
    await catalog.getByRole("group", { name: "Azure" }).waitFor();
    expect(await catalog.getByRole("group", { name: "Azure" }).getByRole("button").allInnerTexts()).toEqual(expect.arrayContaining([expect.stringMatching(/^Entregar/), expect.stringMatching(/^Crear una Task bajo su HU/), expect.stringMatching(/^Clonar la HU a otro sprint/), expect.stringMatching(/^Mover a otro sprint/)]));
    await panel.getByRole("button", { name: /^Cuando:/ }).click();
    await catalog.scrollIntoViewIfNeeded();
    await shot(lead, "linky-constructor-3-catalogo-de-acciones");

    // Entonces 1: comentar con el título de cada Task, sin escribir expresiones.
    await catalog.getByRole("button", { name: /^Comentar/ }).click();
    await panel.getByLabel("Comentario").fill("Revisado:");
    await panel.getByRole("button", { name: "Poner título" }).click();
    expect(await panel.getByLabel("Comentario").inputValue()).toBe("Revisado: {titulo}");
    // Entonces 2 y 3: un mensaje a la persona de cada Task, y una etiqueta; luego la etiqueta sube antes del mensaje.
    await panel.getByRole("button", { name: "Agregar paso" }).click();
    await catalog.getByRole("button", { name: /^Escribirle a alguien/ }).click();
    await panel.getByLabel("Para").click();
    await lead.getByRole("option", { name: "La persona de cada HU o Task" }).click();
    await panel.getByLabel("Mensaje", { exact: true }).fill("Quedó revisada la Task");
    await panel.getByRole("button", { name: "Poner número" }).click();
    await panel.getByRole("button", { name: "Agregar paso" }).click();
    await catalog.getByRole("button", { name: /^Poner o quitar etiquetas/ }).click();
    await panel.getByLabel("Poner", { exact: true }).fill("Revisión semanal");
    await panel.getByRole("button", { name: "Subir el paso 3" }).click();
    expect(await flow.getByRole("button", { name: /^Entonces \d:/ }).allInnerTexts()).toEqual([expect.stringMatching(/Comentar/), expect.stringMatching(/Poner la etiqueta Revisión semanal/), expect.stringMatching(/Escribirle a la persona de cada una/)]);

    // Cuando: cada viernes a las 17:00. Si: mis Tasks en curso.
    await panel.getByRole("button", { name: /^Cuando:/ }).click();
    for (const d of ["lunes", "martes", "miércoles", "jueves"]) await panel.getByRole("button", { name: d, exact: true }).click();
    await panel.getByLabel("Hora", { exact: true }).fill("17:00");
    await panel.getByRole("button", { name: /^Si:/ }).click();
    await panel.getByRole("group", { name: "En estado" }).getByRole("button", { name: "En curso" }).click();
    await panel.getByRole("button", { name: /^Si:/ }).click();
    await panel.getByLabel("Nombre").fill("Revisión del viernes");
    expect(await panel.locator(".flow-sentence").innerText()).toBe("Cada viernes a las 17:00, menos festivos, tus HU y Tasks en curso → Comentar «Revisado: su título», poner la etiqueta Revisión semanal y escribirle a la persona de cada una: «Quedó revisada la Task su número».");
    await panel.locator(".flow-sentence").scrollIntoViewIfNeeded();
    await quiet(lead);
    await shot(lead, "linky-constructor-2-flujo-en-tarjetas");

    // «Ver qué haría ahora»: la vista previa real de Azure y el mensaje, sin escribir nada.
    await panel.getByRole("button", { name: "Ver qué haría ahora" }).click();
    const preview = panel.getByRole("region", { name: "Lo que haría ahora" });
    await preview.getByText(/#4102/).first().waitFor();
    expect(await preview.innerText()).toMatch(/Le escribiría a Jonathan Contreras: «Quedó revisada la Task 4102»/);
    expect(await a.store.automations(camila.user.id)).toEqual([]);
    expect(await a.store.messages(jonathan.user.id, camila.user.id, { limit: 5 })).toEqual([]);
    await preview.getByText(/^No se escribió nada/).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot(lead, "linky-constructor-4-ver-que-haria-ahora");
    await panel.getByRole("button", { name: "Guardar y activar" }).click();
    await panel.locator(".auto:not(.auto--template)", { hasText: "Revisión del viernes" }).getByText(/Comentar «Revisado: su título»/).waitFor();
    const [saved] = await a.store.automations(camila.user.id);
    expect(saved.body).toMatchObject({ cuando: { tipo: "semanal", dias: [5], hora: "17:00" }, si: { estados: ["en_curso"] }, pasos: [{ tipo: "comentar", texto: "Revisado: {titulo}" }, { tipo: "etiquetar", poner: ["Revisión semanal"] }, { tipo: "mensaje", para: "su_persona" }] });
    await panel.getByRole("button", { name: "Cerrar", exact: true }).click();

    // 3. Desde el chat: «créame una automatización que…» arma el mismo flujo de pasos; como escribe a otra persona, pregunta.
    const member = await enter("persona.demo@ejemplo.com");
    const flowFromChat = { nombre: "Avisar si una Task se vence", cuando: { tipo: "regla", reglas: ["A1"] }, pasos: [{ tipo: "recordar", texto: "La Task {numero} «{titulo}» se venció: entrégala o cambia su fecha." }, { tipo: "mensaje", para: "lider", texto: "Se me venció la Task {numero}; ya la estoy revisando." }] };
    script.push(calls(["h1", "herramientas_buscar", { necesidad: "crear una automatización", nombres: ["automatizacion_guardar", "automatizacion_probar"] }]), calls(["g1", "automatizacion_guardar", flowFromChat]), say("Listo: cuando una Task tuya se venza, te aviso y le escribo a Camila."));
    await member.getByRole("textbox", { name: "Mensaje" }).fill("Créame una automatización que me avise si una Task se vence y le escriba a mi líder.");
    await member.getByRole("button", { name: "Enviar" }).click();
    const card = member.locator(".approval", { hasText: "Guardar automatización" });
    await card.getByText(/Cuando una Task tuya empiece a incumplir la regla A1/).waitFor();
    expect(await card.innerText()).toMatch(/2\. Escribirle a tu líder/);
    await quiet(member);
    await shot(member, "linky-constructor-5-desde-el-chat");
    await card.getByRole("button", { name: "Permitir", exact: true }).click();
    await member.getByText("te aviso y le escribo a Camila").waitFor();
    expect((await a.store.automations(jonathan.user.id)).map((x) => x.body.pasos.map((p) => p.tipo))).toEqual([["recordar", "mensaje"]]);
    panel = await openPanel(member);
    await panel.locator(".auto:not(.auto--template)", { hasText: "Avisar si una Task se vence" }).getByText("Atenta a las reglas del área").waitFor();
    expect(errors).toEqual([]);
  }, 400_000);
});
