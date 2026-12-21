/**
 * El lienzo de automatizaciones en 1366×768 (interfaz compilada en Chrome o Edge sin ventana, servidor real, Azure simulado):
 * - Un flujo largo: al elegir un nodo se abren sus ajustes y el lienzo se mueve para que se vea ese nodo y lo más posible del
 *   flujo (desde el disparador si cabe); «Ver todo» deja todo el flujo a la vista.
 * - Dos ramas que se juntan: el paso común muestra sus dos entradas («Le llega de»), una se quita y otra se agrega.
 * - Un Si sobre un correo: con «Llega un correo», el Si mira el correo (quién lo envía y el asunto).
 * Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda las capturas.
 */
import type { Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Automation } from "../shared/work.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { LINKY } from "./e2e/googleApps.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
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

const week = { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "17:30" } as const;
const remind = (texto: string) => ({ tipo: "recordar", texto });

/** El flujo más largo en fila: el disparador y doce pasos. */
const long = {
  nombre: "Repaso largo de la semana",
  cuando: week,
  pasos: ["Revisar el tablero", "Mirar lo vencido", "Ordenar el sprint", "Avisar al equipo", "Revisar las HU", "Mirar las horas", "Preparar el informe", "Revisar la hoja", "Escribir al líder", "Mirar el correo", "Anotar pendientes", "Cerrar el día"].map(remind),
};
/** Por Sí comenta, por No recuerda, y las dos ramas se juntan en un resumen. */
const joined = {
  nombre: "Repaso con ramas que se juntan",
  cuando: week,
  si: { tipo: "task", persona: "yo" },
  pasos: [{ tipo: "comentar", texto: "Sigue en curso" }, remind("Revisar {numero}"), remind("Repasado {numero}")],
  grafo: {
    nodos: [
      { id: "si1", clase: "si", si: { estados: ["en_curso"] } },
      { id: "a", clase: "paso", paso: 0 },
      { id: "b", clase: "paso", paso: 1 },
      { id: "c", clase: "paso", paso: 2 },
    ],
    aristas: [
      { de: "inicio", a: "si1" },
      { de: "si1", a: "a", salida: "si" },
      { de: "si1", a: "b", salida: "no" },
      { de: "a", a: "c" },
      { de: "b", a: "c" },
    ],
  },
};
/** Con «Llega un correo»: el Si mira quién lo envía y el asunto. */
const onMail = {
  nombre: "Correos urgentes de clientes",
  cuando: { tipo: "correo", etiqueta: "Clientes" },
  pasos: [remind("Urgente: {asunto}"), remind("Leer luego: {asunto}")],
  grafo: {
    nodos: [
      { id: "s", clase: "si", si: { remitente: "cliente@empresa.co", asunto: "urgente" } },
      { id: "a", clase: "paso", paso: 0 },
      { id: "b", clase: "paso", paso: 1 },
    ],
    aristas: [
      { de: "inicio", a: "s" },
      { de: "s", a: "a", salida: "si" },
      { de: "s", a: "b", salida: "no" },
    ],
  },
};

describe("lienzo en 1366×768: ajustes abiertos, ramas que se juntan y un Si sobre un correo", () => {
  it("el nodo elegido y lo más posible del flujo a la vista, dos entradas en un paso y el Si que mira el correo", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Lienzo en 1366: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    // Con dirección pública (el servidor del área): hay puente de Google, y con él el disparador «Llega un correo».
    const a = await makeApp("sqlite", "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY, origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, puente: { waitMs: 30_000 } });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const camila = await addMember(a, admin, "responsable.demo@ejemplo.com", "Camila Restrepo", "203.0.113.41", { role: "lider", teamTag: "CAMILA RESTREPO" });
    await a.store.updateUser(camila.user.id, { onboarded: true });
    await a.store.forgetDevices(camila.user.id);
    const made: Record<string, Automation> = {};
    for (const [k, body] of Object.entries({ long, joined, onMail })) {
      const r = await camila.browser.req("POST", "/api/automations", body);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      made[k] = r.body as unknown as Automation;
    }

    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1366, height: 768 } });
    cleanup.push(() => context.close());
    const page: Page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("responsable.demo@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();

    const editor = page.getByRole("main", { name: "Editor de automatización" });
    const open = async (id: string) => {
      await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
      const list = page.getByRole("main", { name: "Automatizaciones" });
      await list.getByRole("group", { name: "Para ti" }).waitFor();
      await page.evaluate((to) => (history.pushState(null, "", to), dispatchEvent(new PopStateEvent("popstate"))), `/automatizaciones/${id}`);
      await editor.locator(".flow-canvas .fnode").first().waitFor();
      await page.waitForTimeout(500);
    };
    const node = (name: RegExp) => editor.locator(".flow-canvas .fnode__main").and(editor.getByRole("button", { name }));
    /** Qué nodos se ven completos dentro del lienzo. */
    const inView = async () =>
      page.evaluate(() => {
        const box = document.querySelector(".flow-canvas")!.getBoundingClientRect();
        return [...document.querySelectorAll(".flow-canvas .fnode")].map((n) => {
          const r = n.getBoundingClientRect();
          return { label: n.querySelector(".fnode__main")!.getAttribute("aria-label")!, sel: n.classList.contains("is-selected"), inside: r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1 };
        });
      });
    const settle = () => page.waitForTimeout(700);

    // 1. Flujo largo: al elegir el primer paso, sus ajustes se abren y el disparador sigue a la vista.
    await open(made.long.id);
    // Al abrirlo, el flujo largo se ve desde el disparador.
    expect((await inView()).find((n) => /^Disparador/.test(n.label))?.inside).toBe(true);
    await node(/^Paso 1:/).click();
    await editor.locator(".flow-inspector").waitFor();
    await settle();
    let seen = await inView();
    expect(seen.find((n) => n.sel)?.inside).toBe(true);
    expect(seen.find((n) => /^Disparador/.test(n.label))?.inside, JSON.stringify(seen)).toBe(true);
    const first = seen.filter((n) => n.inside).length;
    expect(first).toBeGreaterThanOrEqual(3);
    // El último paso: queda a la vista y, con él, los que caben antes (no solo él).
    await node(/^Paso 12:/).evaluate((el: HTMLElement) => el.click());
    await settle();
    seen = await inView();
    expect(seen.find((n) => n.sel)?.inside, JSON.stringify(seen)).toBe(true);
    expect(seen.filter((n) => n.inside).length).toBeGreaterThanOrEqual(first - 1);
    await shot(page, "lienzo-1366-ajustes-abiertos");
    // «Ver todo»: todo el flujo cabe, con los ajustes abiertos.
    await editor.getByRole("button", { name: "Ver todo el flujo" }).click();
    await settle();
    seen = await inView();
    expect(seen.every((n) => n.inside), JSON.stringify(seen)).toBe(true);
    await shot(page, "lienzo-1366-ver-todo");

    // 2. Ramas que se juntan: el paso común muestra sus dos entradas; quitar una y volver a agregarla.
    await open(made.joined.id);
    await node(/^Paso 3:/).click();
    const inputs = editor.getByRole("region", { name: "Le llega de" });
    const entries = inputs.locator(".flow-inputs__list li");
    await expect.poll(() => entries.allInnerTexts()).toEqual(["1. Comentar", "2. Recordarme"]);
    expect(await editor.locator(".flow-canvas .react-flow__edge").count()).toBe(5);
    await shot(page, "ramas-que-se-juntan");
    await inputs.getByRole("button", { name: /^Quitar la entrada desde 1\. Comentar/ }).click();
    await expect.poll(() => entries.allInnerTexts()).toEqual(["2. Recordarme"]);
    await pickOption(page, inputs.getByLabel("Otra entrada"), "1. Comentar");
    await expect.poll(() => entries.allInnerTexts()).toEqual(["2. Recordarme", "1. Comentar"]);
    expect(await editor.locator(".flow-canvas .react-flow__edge").count()).toBe(5);

    // 3. Un Si sobre un correo: mira el correo que llegó, quién lo envía y el asunto.
    await open(made.onMail.id);
    await node(/^Condición:/).click();
    const side = editor.locator(".flow-inspector");
    await side.getByText("Condición · Si").waitFor();
    expect(await side.getByLabel("Quién lo envía contiene").inputValue()).toBe("cliente@empresa.co");
    expect(await side.getByLabel("El asunto contiene").inputValue()).toBe("urgente");
    expect(await node(/^Condición:/).getAttribute("aria-label")).toMatch(/el correo es de «cliente@empresa\.co» y el asunto dice «urgente»/);
    await shot(page, "si-sobre-un-correo");
    expect(errors).toEqual([]);
  }, 300_000);
});

/** Elige una opción de un Select propio (botón con lista) o de un select nativo. */
async function pickOption(page: Page, field: Locator, label: string) {
  if ((await field.evaluate((el) => el.tagName)) === "SELECT") return field.selectOption({ label });
  await field.click();
  await page.getByRole("option", { name: label, exact: true }).click();
}
