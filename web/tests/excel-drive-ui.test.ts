/**
 * Un Excel guardado en Drive desde la interfaz: el líder lo vincula con su enlace, la persona pide en el chat un cambio en la fila de
 * su Task, ve la vista previa celda por celda, lo permite y recibe lo comprobado en Drive; el archivo que quedó se abre en el visor
 * con su formato. El puente es el Puente.gs real con Drive simulado y el asistente es uno de mentira que solo usa las herramientas.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { randomUUID } from "node:crypto";
import { MockLanguageModelV4 } from "ai/test";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { createFiles } from "../server/files/files.js";
import type { Google } from "../server/puente/index.js";
import { workbookGrid } from "../server/documents/edit/index.js";
import type { Attachment, FileKind, UiMessage } from "../shared/protocol.js";
import { cleanup, runCleanup, toolResults } from "./e2e/day.js";
import { LINKY, startGoogleApps } from "./e2e/googleApps.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { LINK, XID, b64, plan } from "./excel-drive-libro.js";
import { FAST, GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { revisor } from "./revisor.js";
import { closeTestStores } from "./stores.js";

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const ANA = "ana@empresa.co", LIDER = "lider@empresa.co";

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(() => ui?.close(), 120_000);

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (r: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: r, raw: r }, usage });
const text = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }];
let n = 0;
const call = (toolName: string, input: unknown, intro: string) => [...text(intro), { type: "tool-call", toolCallId: `x${++n}`, toolName, input: JSON.stringify(input) }, finish("tool-calls")];
const say = (t: string) => [...text(t), finish("stop")];

/** Un asistente de mentira: busca la fila de la Task, prepara el cambio comprobando esa fila, pide permiso y cuenta lo comprobado. */
function scripted(): Ai {
  const steps = (prompt: Array<{ role: string; content: unknown }>) => {
    const r = toolResults(prompt);
    const last = (name: string) => [...r].reverse().find((x) => x.name === name);
    const read = last("hoja_leer");
    if (!read) return call("hoja_leer", { hoja: "plan de trabajo", buscar: "598070" }, "Busco la fila de la Task 598070 en el plan. ");
    const prep = last("hoja_preparar");
    if (!prep) {
      const row = (JSON.parse(read.text) as { filas: Array<Record<string, unknown>> }).filas[0];
      return call("hoja_preparar", { hoja: "plan de trabajo", pestana: "Plan", cambios: [{ celda: `C${row.fila}`, valor: 3 }], verificar: [{ celda: `A${row.fila}`, valor: String(row.A) }] }, `Es la fila ${row.fila}. `);
    }
    const apply = last("hoja_aplicar");
    if (!apply) return call("hoja_aplicar", { snapshot: (JSON.parse(prep.text) as { snapshotHash: string }).snapshotHash }, "Este es el cambio en el Excel de Drive: ");
    if (apply.denied) return say("Entendido: no cambio nada.");
    const done = JSON.parse(apply.text) as { verificadoEnDrive?: string[] };
    return say(`Listo: quedó como versión nueva del mismo archivo en Drive. Lo volví a leer y cambió solo esto:\n\n${(done.verificadoEnDrive ?? []).map((v) => `- ${v}`).join("\n")}`);
  };
  const model = new MockLanguageModelV4({
    doGenerate: revisor() as never,
    doStream: async (o: { prompt: unknown }) => ({ stream: new ReadableStream({ start: (c) => (steps(o.prompt as never).forEach((p) => c.enqueue(p)), c.close()) }) }) as never,
  });
  return { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
}

describe("Excel guardado en Drive en la interfaz", () => {
  it("se vincula, se cambia desde el chat con vista previa y permiso, y el archivo conserva su formato", async (ctx) => {
    if (!ui) return ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    let google!: Google;
    const a = await makeApp("sqlite", "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY, origins: new Set([origin, ORIGIN]) }, FAST, true, { staticDir: ui!.dist, ai: scripted(), puente: { waitMs: 30_000, lapsPerMinute: 100_000, clock: () => Date.parse("2026-12-16T10:00:00-05:00") }, onRoutes: (r) => void (google = r.google) });
    const g = await startGoogleApps(() => a.app);
    cleanup.push(g.close);
    // Sin fechas a la vista: la columna de entrega va vacía.
    await g.file({ id: XID, title: "Plan de trabajo del área.xlsx", excel: true, xlsx: b64(plan({ F3: null })) });
    const admin = await bootstrapAdmin(a);
    expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
    const { browser: lider, user: jefe } = await addMember(a, admin, LIDER, "Persona Líder", "203.0.113.12", { role: "lider" });
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.13", { leaderId: jefe.id });
    for (const [p, email, id] of [[lider, LIDER, jefe.id], [ana, ANA, user.id]] as const) {
      await a.store.updateUser(id, { onboarded: true });
      expect(await g.open(email, String((await p.req("POST", "/api/connectors/google/puente/start")).body.url))).toMatch(/^Listo/);
    }
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    let on = true;
    const minutes = (async () => {
      while (on) {
        for (const email of [LIDER, ANA]) await g.tick(email);
        await new Promise((r) => setTimeout(r, 150));
      }
    })();
    cleanup.push(async () => {
      on = false;
      await minutes;
    });

    const enter = async (email: string): Promise<Page> => {
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 860 } });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(90_000);
      await page.goto(origin);
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      return page;
    };

    // ---- el líder vincula el Excel con el enlace que copia de Drive
    const lead = await enter(LIDER);
    await lead.getByRole("button", { name: "Conectores" }).first().click();
    const card = lead.locator(".conn", { has: lead.locator(".conn__name", { hasText: /^Google$/ }) });
    await card.locator(".pill", { hasText: "Conectado" }).waitFor();
    if (!/is-open/.test((await card.getAttribute("class")) ?? "")) await card.locator(".conn__head").click();
    await lead.getByLabel("Enlace de la hoja").fill(LINK);
    await lead.getByLabel("Enlace de la hoja").press("Enter");
    await lead.getByText("«Plan de trabajo del área.xlsx» vinculada.").waitFor();
    await lead.getByText("Excel en Drive · 2 pestañas").waitFor();
    await lead.getByLabel("Enlace de la hoja").scrollIntoViewIfNeeded();
    await shot(lead, "excel-drive-1-vinculado");
    const sheetId = (await google.sheets.view((await a.store.userById(jefe.id))!)).hojas[0].id;
    expect((await lider.req("PUT", `/api/sheets/${sheetId}/shares`, { personas: [{ persona: user.id, gid: 3, encabezado: 2, limite: { tipo: "filas", columna: "Responsable", valor: "Ana Pérez" } }] })).status).toBe(200);

    // ---- Ana lo pide en el chat: vista previa celda por celda y, hasta su permiso, Drive no cambia
    const page = await enter(ANA);
    await page.getByRole("textbox", { name: "Mensaje" }).fill("En el plan de trabajo pon 3 en el lunes de la Task 598070");
    await page.getByRole("button", { name: "Enviar" }).click();
    const allow = page.getByRole("button", { name: "Permitir", exact: true });
    await allow.waitFor();
    await page.waitForTimeout(800);
    await shot(page, "excel-drive-2-vista-previa");
    await page.getByText("C3 · Lunes · Task 598070 Tablero: 1 → 3").filter({ visible: true }).first().waitFor();
    expect((await g.drive(XID)).revisions).toHaveLength(1);
    await allow.click();
    await page.getByText(/Lo volví a leer y cambió solo esto/).waitFor();
    await page.getByText("Plan!C3: 1 → 3").filter({ visible: true }).first().waitFor();
    await shot(page, "excel-drive-3-comprobado-en-drive");
    const drive = await g.drive(XID);
    expect(drive.revisions.map((r) => r.by)).toEqual(["Persona Líder", ANA]);
    expect((await workbookGrid("p.xlsx", Buffer.from(drive.xlsx, "base64"))).find((s) => s.gid === 3)!.cells["3:3"]).toEqual({ v: 3 });

    // ---- el archivo que quedó en Drive, en el visor: colores, combinadas y el formato condicional del 3
    const files = createFiles(a.t.dir, a.t.keys, a.store);
    const before = await files.save(user.id, "Plan de trabajo del área (antes).xlsx", plan({ F3: null }));
    const saved = await files.save(user.id, "Plan de trabajo del área.xlsx", Buffer.from(drive.xlsx, "base64"));
    const chat = await a.store.createConversation(user.id, "Versión que quedó en Drive");
    await a.store.linkFiles(user.id, chat, [before.id, saved.id]);
    const att = (f: typeof saved): Attachment => ({ id: f.id, name: f.name, mediaType: f.mediaType, kind: f.kind as FileKind, size: f.size });
    const transcript: UiMessage[] = [{ id: randomUUID(), role: "user", createdAt: Date.now(), text: "Así estaba el plan y así quedó en Drive.", attachments: [att(before), att(saved)] }];
    await a.store.saveConversation(user.id, chat, { transcript, history: { messages: [], previews: {} } });
    await page.reload();
    await page.getByRole("button", { name: /Versión que quedó en Drive/ }).first().click();
    const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
    for (const [name, file] of [["Plan de trabajo del área (antes).xlsx", "excel-drive-4-antes"], ["Plan de trabajo del área.xlsx", "excel-drive-5-despues-con-formato"]]) {
      await page.locator(".msg--user .att", { hasText: name }).click();
      await viewer.locator(".viewer__name", { hasText: name }).waitFor();
      await viewer.getByRole("cell", { name: "Task 598070 Tablero", exact: true }).waitFor();
      await shot(page, file);
      await page.keyboard.press("Escape");
      await viewer.waitFor({ state: "hidden" });
    }
  }, 300_000);
});
