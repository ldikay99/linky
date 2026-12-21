/**
 * La memoria en la interfaz (navegador sin ventana, modelo simulado): una preferencia se guarda y se cambia conversando, y lo
 * hablado en otro chat llega al actual con un enlace que lo abre. Con LINKY_E2E_SCREENSHOTS guarda las pantallas.
 */
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { FAST, GOOD, ORIGIN, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores, dropTestSchemas } from "./stores.js";

let ui: Ui | null = null;
const cleanup: Array<() => Promise<unknown>> = [];
beforeAll(async () => {
  ui = await openUi();
}, 180_000);
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f().catch(() => undefined);
  await closeTestStores();
});
afterAll(async () => {
  await ui?.close();
  await dropTestSchemas();
});

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (r: string) => ({ type: "finish", finishReason: { unified: r, raw: r }, usage });
const text = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }];
type Prompt = Array<{ role: string; content: string | Array<{ text?: string; toolName?: string; output?: { value?: string } }> }>;

const TABLE = "El tablero de ventas quedó así:\n\n| Parte | Quién | Estado |\n| --- | --- | --- |\n| Consulta por canal | Marcela Ruiz | En revisión |\n| Filtros por mes | Jonathan Contreras | En curso |\n\nMarcela la revisa el jueves.";

/** Un asistente de mentira que usa la memoria como lo haría uno real: los ids salen de lo que leyó. */
function scripted(): Ai {
  let n = 0;
  const call = (toolName: string, input: unknown) => [{ type: "tool-call", toolCallId: `m${++n}`, toolName, input: JSON.stringify(input) }, finish("tool-calls")];
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const p = prompt as unknown as Prompt;
      const last = p.findLastIndex((m) => m.role === "user");
      const asked = (p[last].content as Array<{ text?: string }>)[0].text ?? "";
      const out = (name: string) => p.slice(last).flatMap((m) => (m.role === "tool" ? (m.content as Array<{ toolName?: string; output?: { value?: string } }>) : [])).find((x) => x.toolName === name)?.output?.value;
      // Las instrucciones viajan en varios mensajes de sistema (lo fijo y lo de la persona): los recuerdos van en el segundo.
      const id = /- \[([0-9a-f]{8})\]/.exec(p.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n"))?.[1];
      const parts = /tablero de ventas/.test(asked)
        ? [...text(TABLE), finish("stop")]
        : /listas/.test(asked)
          ? out("memoria_guardar") ? [...text("Listo: cambié esa preferencia. Desde ahora te respondo con listas cortas."), finish("stop")] : call("memoria_guardar", { texto: "Prefiere las respuestas en listas cortas", reemplaza: id })
          : /tablas/.test(asked)
            ? out("memoria_guardar") ? [...text("Guardado: te respondo con tablas cuando haya datos para comparar."), finish("stop")] : call("memoria_guardar", { texto: "Prefiere las respuestas en tablas" })
            : !out("memoria_buscar")
              ? call("memoria_buscar", { consulta: "quién revisa el tablero de ventas" })
              : !out("otro_chat")
                ? call("otro_chat", { chat: /» ([0-9a-f]{8}) /.exec(out("memoria_buscar")!)?.[1] ?? "", consulta: "quién revisa el tablero de ventas" })
                : [...text("Lo hablamos en tu chat **¿Cómo quedó el tablero de ventas?**:\n\n- La consulta por canal la revisa **Marcela Ruiz** el jueves.\n- Tú sigues con los filtros por mes, que están en curso."), finish("stop")];
      return { stream: new ReadableStream({ start: (c) => (parts.forEach((x) => c.enqueue(x)), c.close()) }) } as never;
    },
  });
  return { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
}

describe("memoria entre chats en la interfaz", () => {
  it("guarda y cambia una preferencia, la muestra en Memoria y trae lo de otro chat con su enlace", async (ctx) => {
    if (!ui) return ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: ui.dist, ai: scripted() });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "jonathan@ejemplo.com", "Jonathan Contreras");
    const me = (await a.store.userByEmail("jonathan@ejemplo.com"))!;
    await a.store.updateUser(me.id, { onboarded: true });
    const context = await ui.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1366, height: 800 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("jonathan@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    const box = page.getByLabel("Mensaje", { exact: true });
    const answer = page.locator(".msg--assistant").last();
    const ask = async (t: string, reply: string) => {
      await box.fill(t);
      await page.keyboard.press("Enter");
      await answer.getByText(reply).last().waitFor({ timeout: 30_000 });
    };

    await ask("¿Cómo quedó el tablero de ventas?", "Marcela la revisa el jueves.");
    await page.getByRole("button", { name: /Nueva conversación|Nuevo chat/ }).first().click();
    await ask("Prefiero las respuestas en tablas", "te respondo con tablas");
    await ask("Mejor en listas cortas, no en tablas", "cambié esa preferencia");
    await answer.getByRole("button", { name: /Guardando en la memoria/ }).click();
    await answer.getByText("Antes: Prefiere las respuestas en tablas").waitFor();
    await shot(page, "memoria-chat");

    await page.getByRole("button", { name: /Jonathan Contreras/ }).first().click();
    await page.getByRole("menuitem", { name: "Memoria" }).click();
    const panel = page.getByRole("dialog", { name: "Memoria" });
    await panel.getByText("Prefiere las respuestas en listas cortas").waitFor();
    expect(await panel.locator(".mem").count()).toBe(1);
    await shot(page, "memoria-panel");
    await panel.getByRole("button", { name: "Cerrar" }).click();

    await page.getByRole("button", { name: /Nueva conversación|Nuevo chat/ }).first().click();
    await ask("¿Quién quedó de revisar lo de ventas?", "filtros por mes");
    const link = answer.getByRole("button", { name: /De otro chat/ });
    await link.waitFor();
    await shot(page, "otro-chat");
    await link.click();
    await page.locator(".msg--assistant").getByText("Marcela la revisa el jueves.").waitFor({ timeout: 10_000 });
    expect(errors).toEqual([]);
  }, 180_000);
});
