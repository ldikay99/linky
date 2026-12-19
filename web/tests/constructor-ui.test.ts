/**
 * El constructor de automatizaciones desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real del
 * área, Azure simulado y un modelo simulado: «Usar» una plantilla abre el flujo lleno en el lienzo; se arma un flujo de varios
 * pasos desde la paleta (cada uno después del anterior), se ve en una frase y en el lienzo, «Probar» marca lo que
 * haría cada nodo sin escribir nada, y desde el chat se crea otra con el mismo modelo. Sin Chrome ni Edge se salta. Con
 * LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { MockLanguageModelV4 } from "ai/test";
import type { Locator, Page } from "playwright-core";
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
      // Las automatizaciones son páginas (la lista y el editor), no un panel encima.
      const panel = page.getByRole("main");
      await panel.getByRole("group", { name: "Para ti" }).waitFor();
      return panel;
    };
    /** La frase del flujo va en sus ajustes (columna derecha). */
    const sentence = async (page: Page, panel: Locator) => {
      await panel.getByRole("button", { name: "Ajustes del flujo" }).click();
      const text = await panel.locator(".flow-sentence").innerText();
      await page.keyboard.press("Escape");
      return text;
    };
    const quiet = (page: Page) => page.locator(".toast").first().waitFor({ state: "detached" }).catch(() => undefined);

    // 1. «Usar» una plantilla de Azure abre el flujo lleno en el lienzo: el disparador y sus dos pasos.
    const lead = await enter("responsable.demo@ejemplo.com");
    let panel = await openPanel(lead);
    await panel.getByRole("button", { name: "Usar Entregar las Tasks del día con aviso" }).click();
    const flow = panel.locator(".flow-canvas");
    const node = (name: RegExp) => flow.locator(".fnode__main").and(panel.getByRole("button", { name }));
    /** Toca un nodo del lienzo; si quedó fuera de la vista (el lienzo se angosta con los ajustes abiertos), primero «Ver todo». */
    const tap = async (name: RegExp) => {
      const [box, area] = [await node(name).boundingBox(), await flow.boundingBox()];
      if (!box || !area || box.x < area.x || box.x + box.width > area.x + area.width) {
        await flow.getByRole("button", { name: "Ver todo el flujo" }).click();
        await lead.waitForTimeout(300);
      }
      await node(name).click();
    };
    await node(/^Paso 2:/).waitFor();
    expect(await sentence(lead, panel)).toMatch(/^De lunes a viernes a las 17:30, menos festivos, tus Tasks en curso con entrega ese día → Entregarlas con la evidencia «Artefactos: su título» y recordarte/);
    await panel.getByText("Desde la plantilla «Entregar las Tasks del día con aviso»").waitFor();
    await shot(lead, "linky-constructor-1-usar-abre-el-flujo");
    await panel.getByRole("button", { name: "Automatizaciones" }).click();

    // 2. Uno nuevo desde la paleta: empieza por el disparador y la paleta, por grupos y con lo que hace cada uno.
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    const catalog = panel.getByRole("region", { name: "Catálogo de nodos" });
    await catalog.getByRole("group", { name: "Azure" }).waitFor();
    expect(await catalog.getByRole("group", { name: "Azure" }).getByRole("button").allInnerTexts()).toEqual(expect.arrayContaining([expect.stringMatching(/^Entregar/), expect.stringMatching(/^Crear una Task bajo su HU/), expect.stringMatching(/^Clonar la HU a otro sprint/), expect.stringMatching(/^Mover a otro sprint/)]));
    await shot(lead, "linky-constructor-3-catalogo-de-acciones");

    // Paso 1: comentar con el título de cada Task, sin escribir expresiones.
    await catalog.getByRole("button", { name: /^Comentar/ }).click();
    await panel.getByLabel("Comentario").fill("Revisado:");
    await panel.getByRole("button", { name: "Poner título" }).click();
    expect(await panel.getByLabel("Comentario").inputValue()).toBe("Revisado: {titulo}");
    // Pasos 2 y 3: una etiqueta y un mensaje a la persona de cada Task; cada uno va después del que está elegido.
    await catalog.getByRole("button", { name: /^Poner o quitar etiquetas/ }).click();
    await panel.getByLabel("Poner", { exact: true }).fill("Revisión semanal");
    await catalog.getByRole("button", { name: /^Escribirle a alguien/ }).click();
    const inspector = panel.locator(".flow-inspector");
    await inspector.getByLabel("Para").click();
    await lead.getByRole("option", { name: "La persona de cada HU o Task" }).click();
    await inspector.getByLabel("Mensaje", { exact: true }).fill("Quedó revisada la Task");
    await inspector.getByRole("button", { name: "Poner número" }).click();
    await expect.poll(() => flow.locator(".fnode__main").and(panel.getByRole("button", { name: /^Paso \d:/ })).allInnerTexts()).toEqual([expect.stringMatching(/Comentar/), expect.stringMatching(/Poner la etiqueta Revisión semanal/), expect.stringMatching(/Escribirle a la persona de cada una/)]);

    // El disparador: cada viernes a las 17:00, con mis Tasks en curso.
    await tap(/^Disparador:/);
    for (const d of ["lunes", "martes", "miércoles", "jueves"]) await inspector.getByRole("button", { name: d, exact: true }).click();
    await inspector.getByLabel("Hora", { exact: true }).fill("17:00");
    await inspector.getByRole("group", { name: "En estado" }).getByRole("button", { name: "En curso" }).click();
    await inspector.getByRole("button", { name: "Cerrar la configuración" }).click();
    await panel.getByRole("textbox", { name: "Nombre", exact: true }).fill("Revisión del viernes");
    await panel.getByRole("button", { name: "Ajustes del flujo" }).click();
    expect(await panel.locator(".flow-sentence").innerText()).toBe("Cada viernes a las 17:00, menos festivos, tus HU y Tasks en curso → Comentar «Revisado: su título», poner la etiqueta Revisión semanal y escribirle a la persona de cada una: «Quedó revisada la Task su número».");
    await quiet(lead);
    await shot(lead, "linky-constructor-2-flujo-en-tarjetas");

    // «Probar»: la vista previa real de Azure y el mensaje, sin escribir nada.
    await lead.keyboard.press("Escape");
    await panel.getByRole("button", { name: "Probar" }).click();
    await panel.locator(".flow-note", { hasText: /#4102.*No se escribió nada/ }).waitFor();
    await tap(/^Paso 3:/);
    const preview = inspector.getByRole("region", { name: "Lo que haría" });
    expect(await preview.innerText()).toMatch(/Le escribiría a Jonathan Contreras: «Quedó revisada la Task 4102»/);
    expect(await a.store.automations(camila.user.id)).toEqual([]);
    expect(await a.store.messages(jonathan.user.id, camila.user.id, { limit: 5 })).toEqual([]);
    await shot(lead, "linky-constructor-4-ver-que-haria-ahora");
    // Al guardarla se queda en el editor (ya con su dirección); la lista la muestra con su frase.
    await panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await panel.getByRole("button", { name: "Guardado" }).waitFor();
    await panel.getByRole("button", { name: "Automatizaciones" }).click();
    await panel.locator(".auto:not(.auto--template)", { hasText: "Revisión del viernes" }).getByText(/Comentar «Revisado: su título»/).waitFor();
    const [saved] = await a.store.automations(camila.user.id);
    expect(saved.body).toMatchObject({ cuando: { tipo: "semanal", dias: [5], hora: "17:00" }, si: { estados: ["en_curso"] }, pasos: [{ tipo: "comentar", texto: "Revisado: {titulo}" }, { tipo: "etiquetar", poner: ["Revisión semanal"] }, { tipo: "mensaje", para: "su_persona" }] });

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
