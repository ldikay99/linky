/**
 * El editor de automatizaciones en el lienzo, desde la interfaz compilada en un Chrome o Edge sin ventana, con el servidor
 * real del área, Azure simulado y un modelo simulado:
 * - Líder: arma un flujo con un «Si» y sus ramas Sí y No desde la paleta; el nodo de IA lleva su marca y sus reglas; «Ver qué
 *   haría ahora» marca cada nodo; al guardarlo y correrlo, la corrida se abre sobre el lienzo con cada nodo en su color.
 * - «Tu rol» arriba y la tabla «Qué puede cada rol».
 * - Persona: la paleta con candado y motivo en lo que es de líder; las plantillas de líder con candado.
 * - Desde el chat: la automatización con ramas que guarda el asistente se abre en el lienzo.
 * Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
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

describe("editor de automatizaciones en el lienzo (navegador sin ventana)", () => {
  it("ramas Sí/No, IA marcada, qué ve cada rol, ver qué haría ahora y la corrida sobre el lienzo, y desde el chat", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Lienzo en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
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
              for (const p of script[Math.min(n++, script.length - 1)] ?? say("Listo.")) c.enqueue(p);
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
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1600, height: 1000 } });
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
      await panel.getByRole("group", { name: "Para ti" }).waitFor();
      return panel;
    };
    const node = (panel: Locator, name: RegExp) => panel.locator(".flow-canvas .fnode__main").and(panel.getByRole("button", { name }));

    // 1. La líder arma el flujo en el lienzo: cada día hábil, un Si (vencidas): por Sí comenta y le pide a Linky un resumen; por No, le recuerda.
    const lead = await enter("responsable.demo@ejemplo.com");
    let panel = await openPanel(lead);
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    const role = panel.getByRole("region", { name: "Tu rol" });
    expect(await role.innerText()).toMatch(/Tu rol: Líder\. Puedes automatizar lo tuyo y lo de tu equipo/);
    const palette = panel.getByRole("region", { name: "Catálogo de nodos" });
    await palette.getByRole("group", { name: "Condiciones" }).getByRole("button", { name: /^Si \(Sí \/ No\)/ }).click();
    const inspector = panel.locator(".flow-inspector");
    await inspector.getByText("Condición · Si").waitFor();
    await inspector.getByLabel("Con fecha").click();
    await lead.getByRole("option", { name: "Cualquiera" }).click();
    await inspector.getByRole("group", { name: "En estado" }).getByRole("button", { name: "En curso" }).click();
    await inspector.getByRole("button", { name: /^Agregar por Sí/ }).click();
    await palette.getByRole("group", { name: "Azure" }).getByRole("button", { name: /^Comentar/ }).click();
    await inspector.getByLabel("Comentario").fill("Revisado en el seguimiento: {titulo}");
    await palette.getByRole("group", { name: "IA" }).getByRole("button", { name: /^Pedirle algo a Linky/ }).click();
    await inspector.getByLabel("Pedido").fill("Resúmeme qué le falta a cada Task en curso de mi equipo para entregarla.");
    await node(panel, /^Condición: Condición · Si/).click();
    await inspector.getByRole("button", { name: /^Agregar por No/ }).click();
    await palette.getByRole("group", { name: "Avisos" }).getByRole("button", { name: /^Recordarme/ }).click();
    await inspector.getByLabel("Texto del aviso").fill("{titulo} sigue en Planeado: arráncala hoy.");
    await node(panel, /^Disparador:/).click();
    await inspector.getByRole("region", { name: "Con cuáles HU o Tasks" }).getByLabel("Qué").click();
    await lead.getByRole("option", { name: "Tasks", exact: true }).click();
    for (const st of ["Planeado", "En curso"]) await inspector.getByRole("group", { name: "En estado" }).getByRole("button", { name: st }).click();
    await inspector.getByRole("button", { name: "Cerrar la configuración" }).click();
    await inspector.getByLabel("Nombre", { exact: true }).fill("Seguimiento diario del equipo");
    await lead.getByRole("button", { name: "Ordenar el lienzo" }).click();
    expect(await panel.locator(".flow-sentence").innerText()).toMatch(/→ Si están en curso: comentar «Revisado en el seguimiento: su título» y pedirle a Linky.*; si no: recordarte/);
    // Las dos salidas del Si, con su etiqueta en el lienzo, y el nodo de IA con su marca.
    await panel.locator(".fedge.is-no").waitFor();
    await expect.poll(() => panel.locator(".fedge.is-si, .fedge.is-no").count()).toBe(2);
    expect(await panel.locator(".fnode.is-si .fnode__exit").allInnerTexts()).toEqual(["Sí", "No"]);
    expect(await node(panel, /Pedirle algo a Linky/).locator(".ai-badge").innerText()).toBe("IA");
    expect(await node(panel, /Comentar/).locator(".ai-badge").count()).toBe(0);
    await lead.mouse.move(5, 5);
    await shot(lead, "01-lienzo-con-rama-si-no");

    // 2. El nodo de IA: su marca y sus «Reglas para la IA»; los demás dicen que no usan IA.
    await node(panel, /Pedirle algo a Linky/).click();
    await inspector.getByText("Con IA: decide con tus «Reglas para la IA» (abajo).").waitFor();
    expect(await inspector.locator("details.flow-ai-rules").getAttribute("open")).not.toBeNull();
    await inspector.getByRole("region", { name: "Reglas para la IA" }).waitFor();
    await inspector.evaluate((el) => (el.scrollTop = 0));
    await shot(lead, "02-nodo-de-ia-y-sus-reglas");
    await node(panel, /Comentar/).click();
    await inspector.getByText("Sin IA: hace siempre lo mismo.").waitFor();
    await inspector.getByRole("region", { name: "Datos que puedes usar" }).getByText("Título", { exact: true }).waitFor();

    // 3. La paleta como líder: sin candados de rol.
    expect(await palette.locator(".pal-item.is-locked", { hasText: "Solo líder" }).count()).toBe(0);
    await palette.getByRole("group", { name: "Azure" }).getByRole("button", { name: /^Crear una HU/ }).scrollIntoViewIfNeeded();
    await shot(lead, "03-paleta-como-lider");

    // 4. Qué puede cada rol.
    await role.getByRole("button", { name: "Qué puede cada rol" }).click();
    const table = lead.getByRole("dialog", { name: "Qué puede cada rol" });
    expect(await table.getByRole("row", { name: /Crear, clonar y cerrar HU/ }).innerText()).toMatch(/No: se lo pide al líder/);
    await shot(lead, "04-que-puede-cada-rol");
    await table.getByRole("button", { name: "Cerrar", exact: true }).click();

    // 5. «Ver qué haría ahora»: cada nodo marcado sobre el lienzo, sin escribir nada.
    await panel.getByRole("button", { name: "Ver qué haría ahora" }).click();
    await panel.locator(".flow-banner", { hasText: "Si corriera ahora" }).waitFor();
    await panel.locator(".fnode__result").first().waitFor();
    expect(await a.store.automations(camila.user.id)).toEqual([]);
    await lead.mouse.move(5, 5);
    await shot(lead, "05-ver-que-haria-ahora");

    // 6. Guardada y corrida: la corrida se abre sobre el lienzo con cada nodo en su color.
    await panel.locator(".flow-inspector").getByRole("button", { name: "Cerrar la configuración" }).click().catch(() => undefined);
    script.push(say("Hay 1 Task vencida en curso: le falta la evidencia."));
    await panel.getByRole("button", { name: "Guardar y activar" }).click();
    const row = panel.locator(".auto:not(.auto--template)").first();
    await row.waitFor();
    const [saved] = await a.store.automations(camila.user.id);
    expect(saved.body.grafo?.nodos.filter((x) => x.clase === "si")).toHaveLength(1);
    expect(saved.body.grafo?.aristas.filter((e) => e.salida).map((e) => e.salida).sort()).toEqual(["no", "si"]);
    await row.getByRole("button", { name: "Ejecutar ahora" }).click();
    await row.locator(".run-tag").first().waitFor();
    await row.locator(".run-tag").first().click();
    await row.getByRole("button", { name: /^Ver en el lienzo/ }).first().click();
    await panel.locator(".flow-banner", { hasText: "Corrida de" }).waitFor();
    await panel.locator(".fnode.run-hecha, .fnode.run-espera, .fnode.run-fallida").first().waitFor();
    // Sin los avisos de la corrida encima.
    for (const x of await lead.getByRole("button", { name: "Cerrar aviso" }).all()) await x.click().catch(() => undefined);
    await lead.locator(".toast").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => undefined);
    await lead.mouse.move(5, 5);
    await shot(lead, "06-corrida-sobre-el-lienzo");
    await panel.getByRole("button", { name: "Cancelar" }).click();
    await panel.getByRole("button", { name: "Cerrar", exact: true }).click();

    // 7. La persona: lo de líder sale con candado y su motivo, y las plantillas de líder también.
    const member = await enter("persona.demo@ejemplo.com");
    panel = await openPanel(member);
    const locked = panel.getByRole("group", { name: "Para líder" }).locator(".auto--template.is-locked");
    expect(await locked.count()).toBeGreaterThan(0);
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    expect(await panel.getByRole("region", { name: "Tu rol" }).innerText()).toMatch(/Tu rol: Usuario\. Puedes automatizar lo tuyo/);
    const mine = panel.getByRole("region", { name: "Catálogo de nodos" });
    const close = mine.getByRole("button", { name: /^Cerrar \(bloqueado: Solo líder\)/ });
    expect(await close.getAttribute("aria-disabled")).toBe("true");
    expect(await close.innerText()).toMatch(/Solo líder: Lo hace quien tiene equipo/);
    await close.focus();
    await member.keyboard.press("Enter");
    await panel.getByRole("alert").getByText(/Lo hace quien tiene equipo: tu líder/).waitFor();
    expect(await a.store.automations(jonathan.user.id)).toEqual([]);
    await mine.getByRole("group", { name: "Azure" }).getByRole("button", { name: /^Crear una HU/ }).scrollIntoViewIfNeeded();
    await shot(member, "07-paleta-como-usuario-con-candados");
    await panel.getByRole("button", { name: "Cancelar" }).click();
    await panel.getByRole("button", { name: "Cerrar", exact: true }).click();

    // 8. Desde el chat: el asistente guarda el mismo grafo (con su rama) y se abre en el lienzo.
    const branchy = {
      nombre: "Mis Tasks del viernes",
      cuando: { tipo: "semanal", dias: [5], hora: "16:00" },
      si: { tipo: "task", estados: ["en_curso"], persona: "yo" },
      pasos: [
        { tipo: "recordar", texto: "Entrega hoy {titulo}." },
        { tipo: "recordar", texto: "{titulo} sigue en curso: revisa su fecha." },
      ],
      grafo: {
        nodos: [
          { id: "si1", clase: "si", si: { fecha: "entrega_hoy" } },
          { id: "a", clase: "paso", paso: 0 },
          { id: "b", clase: "paso", paso: 1 },
        ],
        aristas: [
          { de: "inicio", a: "si1" },
          { de: "si1", a: "a", salida: "si" },
          { de: "si1", a: "b", salida: "no" },
        ],
      },
    };
    script.push(calls(["h1", "herramientas_buscar", { necesidad: "crear una automatización", nombres: ["automatizacion_guardar"] }]), calls(["g1", "automatizacion_guardar", branchy]), say("Listo: cada viernes revisa tus Tasks en curso."));
    await member.getByRole("textbox", { name: "Mensaje" }).fill("Créame una automatización: cada viernes, si una Task en curso entrega hoy me lo recuerda y si no, que revise su fecha.");
    await member.getByRole("button", { name: "Enviar" }).click();
    const card = member.locator(".approval", { hasText: "Guardar automatización" });
    // Solo se avisa a sí misma: es de rutina y se guarda sin preguntar; la tarjeta dice cada paso con su rama.
    await card.getByRole("button", { name: "Abrir en el lienzo" }).waitFor();
    expect(await card.locator(".approval__summary li", { hasText: "si entregan ese día → Recordarte" }).count()).toBe(1);
    expect(await card.locator(".approval__summary li", { hasText: "si no entregan ese día → Recordarte" }).count()).toBe(1);
    await card.getByRole("button", { name: "Abrir en el lienzo" }).click();
    panel = member.getByRole("dialog", { name: "Automatizaciones" });
    await node(panel, /^Condición: Condición · Si\. entregan ese día/).waitFor();
    await panel.locator(".fedge.is-no").waitFor();
    await expect.poll(() => panel.locator(".fedge.is-si, .fedge.is-no").count()).toBe(2);
    await member.mouse.move(5, 5);
    await shot(member, "08-desde-el-chat-en-el-lienzo");

    // 9. En una pantalla mediana, el lienzo sigue (la paleta pasa arriba); en un teléfono, el mismo flujo como lista legible.
    await member.setViewportSize({ width: 960, height: 820 });
    await panel.locator(".flow-canvas").waitFor();
    expect(await panel.locator(".flow-canvas").evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(400);
    await shot(member, "09-pantalla-mediana");
    await member.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("list", { name: "Pasos del flujo" }).waitFor();
    expect(await panel.getByRole("list", { name: "Pasos del flujo" }).locator(".flow-li__via").allInnerTexts()).toEqual(["Sí", "No"]);
    await shot(member, "10-telefono-como-lista");
    expect(errors).toEqual([]);
  }, 400_000);
});
