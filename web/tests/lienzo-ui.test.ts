/**
 * El editor de automatizaciones como página propia (como n8n), desde la interfaz compilada en un Chrome o Edge sin ventana,
 * con el servidor real del área, Azure simulado y un modelo simulado:
 * - Cada automatización tiene su dirección (/automatizaciones/nueva, /automatizaciones/<id>, …/corridas) y atrás del navegador
 *   funciona; nada se abre encima del lienzo.
 * - Líder: arma un flujo con un «Si» y sus ramas Sí y No desde la paleta; el nodo de IA lleva su marca y sus reglas; «Probar»
 *   pinta cada nodo; al guardarla se queda en el editor y, en la pestaña Corridas, la corrida se pinta nodo por nodo.
 * - El rol en la barra y «Qué puede cada rol» como página; al volver, el borrador sigue ahí.
 * - Persona: la paleta con candado y el motivo al pasar el mouse; las plantillas de líder con candado.
 * - Desde el chat: «Abrir en el editor» abre la página del editor.
 * - En 1366×768 y 1920×1080 la página del editor no se desplaza; en un teléfono, el flujo va como lista.
 * Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas en los dos tamaños.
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
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1366, height: 768 } });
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
    const path = (page: Page) => new URL(page.url()).pathname;
    const openList = async (page: Page) => {
      await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
      const list = page.getByRole("main", { name: "Automatizaciones" });
      await list.getByRole("group", { name: "Para ti" }).waitFor();
      expect(path(page)).toBe("/automatizaciones");
      // Es una página: ningún diálogo encima.
      expect(await page.getByRole("dialog").count()).toBe(0);
      return list;
    };
    const editorOf = (page: Page) => page.getByRole("main", { name: "Editor de automatización" });
    const node = (panel: Locator, name: RegExp) => panel.locator(".flow-canvas .fnode__main").and(panel.getByRole("button", { name }));
    /** La página del editor no se desplaza: todo cabe en la ventana. */
    const fits = async (page: Page) => {
      const m = await page.evaluate(() => {
        const main = document.querySelector("main")!;
        return { doc: document.documentElement.scrollHeight - window.innerHeight, main: main.scrollHeight - main.clientHeight };
      });
      expect(m.doc).toBeLessThanOrEqual(0);
      expect(m.main).toBeLessThanOrEqual(0);
    };
    /** Capturas en 1366×768 y 1920×1080 (y en cada tamaño, que la página no se desplace). */
    const both = async (page: Page, name: string, check = true) => {
      for (const [width, height] of [[1920, 1080], [1366, 768]] as const) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(350);
        if (check) await fits(page);
        await shot(page, `${name}-${width}x${height}`);
      }
    };

    // 1. La líder arma el flujo en la página del editor: cada día hábil, un Si (en curso): por Sí comenta y le pide a Linky un resumen; por No, le recuerda.
    const lead = await enter("responsable.demo@ejemplo.com");
    let list = await openList(lead);
    await list.getByRole("button", { name: "Nueva automatización" }).click();
    let panel = editorOf(lead);
    await panel.locator(".flow-canvas").waitFor();
    expect(path(lead)).toBe("/automatizaciones/nueva");
    expect(await panel.locator(".flow-top .role-tag").innerText()).toBe("Líder");
    expect(await panel.locator(".flow-top .role-tag").getAttribute("title")).toMatch(/Puedes automatizar lo tuyo y lo de tu equipo/);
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
    // Esc cierra la columna de ajustes: el lienzo vuelve a ocupar todo el ancho.
    await lead.keyboard.press("Escape");
    await inspector.waitFor({ state: "detached" });
    await panel.getByRole("textbox", { name: "Nombre", exact: true }).fill("Seguimiento diario del equipo");
    await lead.getByRole("button", { name: "Ordenar el lienzo" }).click();
    // La frase del flujo va en los ajustes del flujo, no encima del lienzo.
    await panel.getByRole("button", { name: "Ajustes del flujo" }).click();
    expect(await panel.locator(".flow-sentence").innerText()).toMatch(/→ Si están en curso: comentar «Revisado en el seguimiento: su título» y pedirle a Linky.*; si no: recordarte/);
    await lead.keyboard.press("Escape");
    await inspector.waitFor({ state: "detached" });
    // Las dos salidas del Si, con su etiqueta en el lienzo, y el nodo de IA con su marca.
    await panel.locator(".fedge.is-no").waitFor();
    await expect.poll(() => panel.locator(".fedge.is-si, .fedge.is-no").count()).toBe(2);
    expect(await panel.locator(".fnode.is-si .fnode__exit").allInnerTexts()).toEqual(["Sí", "No"]);
    expect(await node(panel, /Pedirle algo a Linky/).locator(".ai-badge").innerText()).toBe("IA");
    expect(await node(panel, /Comentar/).locator(".ai-badge").count()).toBe(0);
    // Nodos compactos: unos 180 × 56 px.
    const box = await node(panel, /Comentar/).boundingBox();
    expect(box!.width).toBeLessThan(200);
    expect(box!.height).toBeLessThan(64);
    await palette.locator(".flow-palette__list").evaluate((el) => (el.scrollTop = 0));
    await lead.mouse.move(5, 5);
    await both(lead, "01-editor-con-rama-si-no-e-ia");

    // 2. Un nodo elegido: sus ajustes en la columna derecha (el de IA, con su marca y sus «Reglas para la IA»).
    await node(panel, /Pedirle algo a Linky/).click();
    await inspector.getByText("Sigue tus «Reglas para la IA».").waitFor();
    expect(await inspector.locator("details.flow-ai-rules").getAttribute("open")).not.toBeNull();
    await inspector.getByRole("region", { name: "Reglas para la IA" }).waitFor();
    await node(panel, /Comentar/).click();
    await inspector.getByText("Sin IA: hace siempre lo mismo.").waitFor();
    await inspector.getByRole("region", { name: "Datos que puedes usar" }).getByText("Título", { exact: true }).waitFor();
    await node(panel, /Pedirle algo a Linky/).click();
    await inspector.evaluate((el) => (el.scrollTop = 0));
    await lead.mouse.move(5, 5);
    await both(lead, "02-nodo-elegido-con-sus-ajustes");

    // 3. La paleta como líder: sin candados de rol.
    expect(await palette.locator(".pal-item.is-locked", { hasText: "Crear una HU" }).count()).toBe(0);

    // 4. Qué puede cada rol: una página, y al volver el borrador sigue ahí.
    await panel.getByRole("button", { name: "Qué puede cada rol" }).click();
    const roles = lead.getByRole("main", { name: "Qué puede cada rol" });
    expect(await roles.getByRole("row", { name: /Crear, clonar y cerrar HU/ }).innerText()).toMatch(/No: se lo pide al líder/);
    expect(path(lead)).toBe("/automatizaciones/roles");
    expect(await lead.getByRole("dialog").count()).toBe(0);
    await both(lead, "05-que-puede-cada-rol", false);
    await roles.getByRole("button", { name: "Volver" }).click();
    await node(panel, /Pedirle algo a Linky/).waitFor();
    expect(path(lead)).toBe("/automatizaciones/nueva");
    expect(await panel.getByRole("textbox", { name: "Nombre", exact: true }).inputValue()).toBe("Seguimiento diario del equipo");

    // 5. «Probar»: cada nodo pintado sobre el lienzo, sin escribir nada.
    await lead.keyboard.press("Escape");
    await panel.getByRole("button", { name: "Probar" }).click();
    await panel.locator(".flow-note", { hasText: "Si corriera ahora" }).waitFor();
    await panel.locator(".fnode__result").first().waitFor();
    expect(await a.store.automations(camila.user.id)).toEqual([]);

    // 6. Guardada: se queda en el editor, con su dirección. En Corridas, «Ejecutar ahora» y la corrida pintada nodo por nodo.
    script.push(say("Hay 1 Task vencida en curso: le falta la evidencia."));
    await panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await panel.getByRole("button", { name: "Guardado" }).waitFor();
    const [saved] = await a.store.automations(camila.user.id);
    expect(path(lead)).toBe(`/automatizaciones/${saved.id}`);
    expect(saved.body.grafo?.nodos.filter((x) => x.clase === "si")).toHaveLength(1);
    expect(saved.body.grafo?.aristas.filter((e) => e.salida).map((e) => e.salida).sort()).toEqual(["no", "si"]);
    await panel.getByRole("tab", { name: "Corridas" }).click();
    expect(path(lead)).toBe(`/automatizaciones/${saved.id}/corridas`);
    const runs = panel.getByRole("region", { name: "Corridas" });
    await runs.getByText("Aún no ha corrido.").waitFor();
    await runs.getByRole("button", { name: "Ejecutar ahora" }).click();
    await runs.locator(".flow-run.is-on").waitFor();
    await panel.locator(".fnode.run-hecha, .fnode.run-espera, .fnode.run-fallida").first().waitFor();
    expect(new URL(lead.url()).searchParams.get("corrida")).toBeTruthy();
    // Sin los avisos de la corrida encima.
    for (const x of await lead.getByRole("button", { name: "Cerrar aviso" }).all()) await x.click().catch(() => undefined);
    await lead.locator(".toast").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => undefined);
    await lead.mouse.move(5, 5);
    await both(lead, "04-corridas-con-una-corrida-pintada");
    // Atrás del navegador vuelve a la pestaña Editor; «Automatizaciones» vuelve a la lista.
    await lead.goBack();
    await expect.poll(() => path(lead)).toBe(`/automatizaciones/${saved.id}`);
    await panel.getByRole("tab", { name: "Editor", selected: true }).waitFor();
    await panel.getByRole("button", { name: "Automatizaciones" }).click();
    list = lead.getByRole("main", { name: "Automatizaciones" });
    await list.locator(".auto:not(.auto--template)", { hasText: "Seguimiento diario del equipo" }).waitFor();

    // 7. La persona: lo de líder sale con candado (el motivo, al pasar el mouse), y las plantillas de líder también.
    const member = await enter("persona.demo@ejemplo.com");
    list = await openList(member);
    const locked = list.getByRole("group", { name: "Para líder" }).locator(".auto--template.is-locked");
    expect(await locked.count()).toBeGreaterThan(0);
    await list.getByRole("button", { name: "Nueva automatización" }).click();
    panel = editorOf(member);
    expect(await panel.locator(".flow-top .role-tag").innerText()).toBe("Usuario");
    const mine = panel.getByRole("region", { name: "Catálogo de nodos" });
    const close = mine.getByRole("button", { name: /^Cerrar \(bloqueado: Solo líder\)/ });
    expect(await close.getAttribute("aria-disabled")).toBe("true");
    expect(await close.getAttribute("title")).toMatch(/Solo líder: Lo hace quien tiene equipo/);
    expect(await close.innerText()).toBe("Cerrar");
    await close.focus();
    await member.keyboard.press("Enter");
    await panel.getByRole("alert").getByText(/Lo hace quien tiene equipo: tu líder/).waitFor();
    expect(await a.store.automations(jonathan.user.id)).toEqual([]);
    await member.keyboard.press("Escape");
    await mine.getByRole("group", { name: "Azure" }).getByRole("button", { name: /^Crear una HU/ }).hover();
    await both(member, "03-paleta-como-usuario-con-candados");
    await panel.getByRole("button", { name: "Automatizaciones" }).click();
    await member.locator(".nav-btn--primary").click();

    // 8. Desde el chat: el asistente guarda el mismo grafo (con su rama) y «Abrir en el editor» abre la página del editor.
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
    await card.getByRole("button", { name: "Abrir en el editor" }).waitFor();
    expect(await card.locator(".approval__summary li", { hasText: "si entregan ese día → Recordarte" }).count()).toBe(1);
    expect(await card.locator(".approval__summary li", { hasText: "si no entregan ese día → Recordarte" }).count()).toBe(1);
    await card.getByRole("button", { name: "Abrir en el editor" }).click();
    panel = editorOf(member);
    await node(panel, /^Condición: Condición · Si\. entregan ese día/).waitFor();
    const [fromChat] = await a.store.automations(jonathan.user.id);
    expect(path(member)).toBe(`/automatizaciones/${fromChat.id}`);
    await panel.locator(".fedge.is-no").waitFor();
    await expect.poll(() => panel.locator(".fedge.is-si, .fedge.is-no").count()).toBe(2);
    await member.mouse.move(5, 5);
    await shot(member, "06-desde-el-chat-en-el-editor");

    // 9. En una pantalla mediana, el lienzo sigue; en un teléfono, el mismo flujo como lista legible.
    await member.setViewportSize({ width: 960, height: 820 });
    await panel.locator(".flow-canvas").waitFor();
    expect(await panel.locator(".flow-canvas").evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(400);
    await member.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("list", { name: "Pasos del flujo" }).waitFor();
    expect(await panel.getByRole("list", { name: "Pasos del flujo" }).locator(".flow-li__via").allInnerTexts()).toEqual(["Sí", "No"]);
    await shot(member, "07-telefono-como-lista");
    // Atrás del navegador vuelve al chat de donde salió.
    await member.goBack();
    await member.getByRole("textbox", { name: "Mensaje" }).waitFor();
    expect(errors).toEqual([]);
  }, 400_000);
});
