/**
 * Excel guardado en Drive, editado en su sitio por el puente: el Puente.gs real en el Apps Script simulado, con Drive simulado (bytes,
 * md5 y versiones), contra el servidor real. Un libro ficticio con colores, combinadas, formato condicional, validación y fórmulas.
 * Se verifica que se edita el mismo archivo sin perder nada, que no se edita si algo no dice lo esperado o cambió, y que si después de
 * subirlo hay algo distinto de lo aprobado se restaura la versión anterior (sin pisar a quien guardó después).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { type SheetPreview, type SheetsView } from "../shared/puente.js";
import { workbookGrid } from "../server/documents/edit/index.js";
import type { Google } from "../server/puente/index.js";
import { checkOnly, diffBooks, expectedIn } from "../server/puente/excel.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { LINKY, joinByBrowser, startGoogleApps, withMinutes, withPage } from "./e2e/googleApps.js";
import { FAST, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";
import { LINK, XID, b64, plan } from "./excel-drive-libro.js";

vi.setConfig({ testTimeout: 240_000 });
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const ANA = "ana@empresa.co", LIDER = "lider@empresa.co";

const part = (xlsx: string, name: string) => strFromU8(unzipSync(Buffer.from(xlsx, "base64"))[name]);
const cell = (xml: string, ref: string) => new RegExp(`<c r="${ref}"[^>]*?(/>|>.*?</c>)`).exec(xml)?.[0] ?? "";

// ------------------------------------------------------------------------------------------------------ montaje
const googles = new WeakMap<object, Google>();
async function setup(backend: (typeof BACKENDS)[number], opts: { readers?: string[] } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "linky-excel-drive-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  let google!: Google;
  const a = await makeApp(backend, "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY }, FAST, true, { onRoutes: (r) => void (google = r.google), puente: { waitMs: 20_000, lapsPerMinute: 100_000, clock: () => Date.parse("2026-12-16T10:00:00-05:00") } });
  googles.set(a, google);
  const g = await startGoogleApps(() => a.app, { linky: LINKY, direct: true });
  cleanup.push(g.close);
  await g.file({ id: XID, title: "Plan de trabajo del área.xlsx", excel: true, xlsx: b64(plan()), readers: opts.readers });
  const admin = await bootstrapAdmin(a);
  expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
  const { browser: lider, user: jefe } = await addMember(a, admin, LIDER, "Persona Líder", "203.0.113.12", { role: "lider" });
  const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.13", { leaderId: jefe.id });
  for (const [p, email] of [[lider, LIDER], [ana, ANA]] as const) expect(await g.open(email, String((await p.req("POST", "/api/connectors/google/puente/start")).body.url))).toMatch(/^Listo/);
  const linked = await withMinutes(g, LIDER, lider.req("POST", "/api/sheets", { enlace: LINK }));
  expect(linked.status, linked.raw).toBe(200);
  const id = String(linked.body.id);
  expect((await lider.req("PUT", `/api/sheets/${id}/shares`, { personas: [{ persona: user.id, gid: 3, encabezado: 2, limite: { tipo: "filas", columna: "Responsable", valor: "Ana Pérez" } }] })).status).toBe(200);
  const me = (await a.store.userById(user.id))!;
  return { a, g, google, lider, ana, me, id, linked: linked.body, minutes: <T>(w: Promise<T>) => withMinutes(g, ANA, w) };
}

describe.each(BACKENDS)("Excel guardado en Drive (%s)", (backend) => {
  it("se vincula con su enlace, se lee, la vista previa no escribe y se aplica en el mismo archivo sin perder formato; se deshace", async () => {
    const { g, google, ana, me, id, linked, minutes } = await setup(backend);
    expect(linked).toMatchObject({ titulo: "Plan de trabajo del área.xlsx", excel: true, enlace: `https://docs.google.com/spreadsheets/d/${XID}/edit?rtpof=true`, pestanas: [{ gid: 3, nombre: "Plan", encabezado: 2, columnas: ["Tarea", "Responsable", "Lunes", "Martes", "Total", "Entrega"] }, { gid: 1, nombre: "Resumen" }] });
    const { sheets } = google;
    const original = await g.drive(XID);

    const read = await minutes(sheets.read(me, { hoja: "plan de trabajo" }));
    expect(read.filas).toEqual([
      { fila: 3, A: "Task 598070 Tablero", B: "Ana Pérez", C: 1, D: 0, E: 1, F: "18/12/2026", conFormula: ["E"] },
      { fila: 4, C: 2, E: 2, conFormula: ["E"] },
      { fila: 6, A: "Task 598072 Modelo", B: "Ana Pérez", C: 0, D: "0,5 h", E: 0, conFormula: ["E"] },
    ]);
    expect(JSON.stringify(read)).not.toContain("Reporte");

    const bad = (q: Parameters<typeof sheets.prepare>[1], why: RegExp) => expect(minutes(sheets.prepare(me, q))).rejects.toThrow(why);
    await bad({ hoja: id, cambios: [{ celda: "C5", valor: 1 }] }, /no es tuya/);
    await bad({ hoja: id, cambios: [{ celda: "B4", valor: "x" }] }, /combinada \(B3:B4\)/);
    await bad({ hoja: id, cambios: [{ celda: "E3", valor: 9 }] }, /fórmula \(=SUM/);
    // La fila de la Task debe ser la esperada: si no lo es, ni siquiera hay vista previa.
    await bad({ hoja: id, cambios: [{ celda: "C3", valor: 3 }], verificar: [{ celda: "A3", valor: "Task 598099 Otra" }] }, /A3 dice «Task 598070 Tablero», no «Task 598099 Otra»/);

    const p = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C3", valor: 3 }, { celda: "D4", valor: "1/2" }, { celda: "F4", valor: "2026-12-20" }, { celda: "D6", valor: null }], verificar: [{ celda: "A3", valor: "task 598070 tablero" }] }));
    expect(p.resumen).toEqual(["Excel en Drive «Plan de trabajo del área.xlsx», pestaña «Plan»", "C3 · Lunes · Task 598070 Tablero: 1 → 3", "D4 · Martes: vacía → 1/2", "F4 · Entrega: vacía → 2026-12-20", "D6 · Martes · Task 598072 Modelo: 0,5 h → vacía", "Comprobado: A3 dice «task 598070 tablero»"]);
    expect(p.avisos.join(" ")).toMatch(/versión nueva del mismo archivo/);
    expect((await g.drive(XID)).revisions).toHaveLength(1); // la vista previa no escribe

    expect(await sheets.apply(me, p.id, "0".repeat(64))).toMatchObject({ ok: false });
    const done = await minutes(sheets.apply(me, p.id, p.snapshotHash));
    expect(done, done.text).toMatchObject({ ok: true, outcome: ["4 celdas en «Plan de trabajo del área.xlsx», comprobado en Drive", "Plan!C3: 1 → 3", "Plan!D4: vacía → 1/2", "Plan!F4: vacía → 20/12/2026", "Plan!D6: 0,5 h → vacía"] });
    expect(JSON.parse(done.text).verificadoEnDrive).toHaveLength(4);
    expect(await sheets.apply(me, p.id, p.snapshotHash)).toMatchObject({ ok: false }); // dos veces no sube dos veces

    // El mismo archivo, con una versión más; lo demás, igual.
    const now = await g.drive(XID);
    expect(now.revisions.map((r) => r.by)).toEqual(["Persona Líder", ANA]);
    const [before, after] = await Promise.all([workbookGrid("a.xlsx", Buffer.from(original.xlsx, "base64")), workbookGrid("b.xlsx", Buffer.from(now.xlsx, "base64"))]);
    expect(diffBooks(before, after).cells.map((x) => `${x.hoja}!${x.f}:${x.c}`).sort()).toEqual(["Plan!3:3", "Plan!4:4", "Plan!4:6", "Plan!6:4"]);
    const plan1 = after.find((s) => s.name === "Plan")!;
    expect(plan1.cells["3:3"]).toEqual({ v: 3 });
    expect(plan1.cells["4:4"]).toEqual({ v: "1/2" });
    expect(plan1.cells["4:6"]).toEqual({ v: { fecha: "2026-12-20" }, t: "20/12/2026" });
    expect(plan1.cells["6:4"]).toBeUndefined();
    expect(plan1.cells["3:5"]).toMatchObject({ f: "=SUM(C3:D3)", v: 3 }); // la fórmula sigue y se recalculó
    // Colores, fuentes, formato condicional, validación, combinadas y anchos: los mismos bytes.
    expect(part(now.xlsx, "xl/styles.xml")).toBe(part(original.xlsx, "xl/styles.xml"));
    const [s0, s1] = [part(original.xlsx, "xl/worksheets/sheet1.xml"), part(now.xlsx, "xl/worksheets/sheet1.xml")];
    for (const keep of ["mergeCells", "conditionalFormatting", "dataValidations", "cols"]) {
      const of = (xml: string) => new RegExp(`<${keep}[ >].*?</${keep}>`).exec(xml)?.[0];
      expect(of(s1)).toBeTruthy();
      expect(of(s1)).toBe(of(s0));
    }
    expect(cell(s1, "C3")).toMatch(/ s="2"/); // conserva su fondo
    expect(cell(s1, "A1")).toBe(cell(s0, "A1"));
    expect(cell(s1, "E5")).toBe(cell(s0, "E5"));

    // En «Últimos cambios» queda lo comprobado en Drive; deshacer deja el archivo con los valores de antes.
    const view = (await ana.req("GET", "/api/sheets")).body as unknown as SheetsView;
    expect(view.hojas[0]).toMatchObject({ excel: true, de: "Persona Líder" });
    expect(view.cambios[0]).toMatchObject({ id: p.id, estado: "Aplicado", deshacer: true, verificado: expect.arrayContaining(["Plan!C3: 1 → 3"]) });
    const undo = (await minutes(ana.req("POST", `/api/sheets/changes/${p.id}/undo`))).body as unknown as SheetPreview;
    expect((await minutes(ana.req("POST", `/api/sheets/changes/${undo.id}/apply`, { snapshot: undo.snapshotHash }))).status).toBe(200);
    const back = await workbookGrid("c.xlsx", Buffer.from((await g.drive(XID)).xlsx, "base64"));
    expect(diffBooks(before, back).cells).toEqual([]);
    expect((await g.drive(XID)).revisions).toHaveLength(3);
  });

  it("no edita si el archivo cambió desde la vista previa, en esas celdas o en otra parte, ni con permiso de solo lectura", async () => {
    const { g, google, me, id, minutes } = await setup(backend);
    const { sheets } = google;
    // Luis cambió la celda que Ana iba a cambiar.
    const p1 = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C6", valor: 2 }] }));
    await g.driveSave(XID, b64(plan({ C6: 1 })), "Luis Gómez");
    const r1 = await minutes(sheets.apply(me, p1.id, p1.snapshotHash));
    expect(r1).toMatchObject({ ok: false, text: expect.stringMatching(/cambió desde la vista previa \(Luis Gómez lo guardó; cambió C6, fila 6\)\. No se editó: prepara el cambio otra vez/) });
    // Otra parte del archivo: tampoco se edita (el archivo ya no es el que se vio).
    const p2 = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C6", valor: 2 }] }));
    await g.driveSave(XID, b64(plan({ C6: 1, C5: 0 })), "Luis Gómez");
    expect(await minutes(sheets.apply(me, p2.id, p2.snapshotHash))).toMatchObject({ ok: false, text: expect.stringMatching(/Luis Gómez lo guardó en otra parte/) });
    expect((await g.drive(XID)).uploads).toBe(0);
    // Le quitaron la edición después de la vista previa: el script no sube nada, y otra vista previa lo dice de una vez.
    const p3 = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C6", valor: 2 }] }));
    await g.readers({ id: XID, readers: [ANA] });
    expect(await minutes(sheets.apply(me, p3.id, p3.snapshotHash))).toMatchObject({ ok: false, text: expect.stringMatching(/puede ver este archivo, pero no editarlo/) });
    await expect(minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C6", valor: 2 }] }))).rejects.toThrow(/pero no editarlo.*Pide permiso de edición/);
    expect((await g.drive(XID)).uploads).toBe(0);
    const view = await sheets.view(me);
    expect(view.cambios.slice(0, 3).map((c) => c.estado)).toEqual(["No se aplicó", "No se aplicó: la hoja cambió", "No se aplicó: la hoja cambió"]);
  });

  it("si después de subirlo Drive tiene algo distinto de lo aprobado, restaura la versión anterior; si otra persona guardó después, no la pisa", async () => {
    const { g, google, me, id, minutes } = await setup(backend);
    const { sheets } = google;
    const original = await g.drive(XID);

    // Lo que quedó en Drive trae, además, otro cambio: se restaura la versión anterior y se avisa.
    const p1 = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C3", valor: 2 }] }));
    await g.driveNext({ mangle: b64(plan({ C3: 2, D5: 9 })) });
    const r1 = await minutes(sheets.apply(me, p1.id, p1.snapshotHash));
    expect(r1).toMatchObject({ ok: false, text: expect.stringMatching(/había diferencias con lo aprobado \(Plan!D5\): se restauró la versión anterior/) });
    const d1 = await g.drive(XID);
    expect(d1.md5).toBe(original.md5);
    expect(d1.revisions.map((r) => r.md5)).toEqual([original.md5, expect.any(String), original.md5]);
    // Falta lo aprobado: también se restaura.
    const p2 = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C3", valor: 2 }] }));
    await g.driveNext({ mangle: b64(plan({ D3: 1 })) });
    expect(await minutes(sheets.apply(me, p2.id, p2.snapshotHash))).toMatchObject({ ok: false, text: expect.stringMatching(/Plan!D3, C3 no quedó\): se restauró/) });
    expect((await g.drive(XID)).md5).toBe(original.md5);

    // Luis guardó justo después con lo de Ana incluido y algo suyo: queda hecho, sin restaurar, y se dice qué cambió él.
    const p3 = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C3", valor: 2 }] }));
    await g.driveNext({ saveAfter: { xlsx: b64(plan({ C3: 2, C5: 0 })), by: "Luis Gómez" } });
    const r3 = await minutes(sheets.apply(me, p3.id, p3.snapshotHash));
    expect(r3, r3.text).toMatchObject({ ok: true });
    expect(JSON.parse(r3.text).avisos.join(" ")).toMatch(/otra persona guardó el archivo y cambió Plan!C5/);
    const d3 = await g.drive(XID);
    expect(d3.revisions.at(-1)!.by).toBe("Luis Gómez");
    // Luis guardó justo después y borró lo de Ana: no se restaura (borraría lo de Luis); queda sin confirmar.
    const p4 = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C6", valor: 3 }] }));
    await g.driveNext({ saveAfter: { xlsx: b64(plan({ C3: 2, C5: 0, C6: 1 })), by: "Luis Gómez" } });
    expect(await minutes(sheets.apply(me, p4.id, p4.snapshotHash))).toMatchObject({ ok: false, uncertain: true, text: expect.stringMatching(/No se restauró para no borrar su trabajo/) });
    expect((await g.drive(XID)).revisions.at(-1)!.by).toBe("Luis Gómez");
    expect((await sheets.view(me)).cambios[0]).toMatchObject({ estado: "Sin confirmar", porConfirmar: true });
  });

  it("por el navegador de la persona, con el archivo completo de ida y vuelta, funciona igual", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "linky-excel-nav-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const local = "https://linky.local";
    let google!: Google;
    const a = await makeApp(backend, "multi", { ownMachine: false, interactiveLogin: false, publicUrl: local }, FAST, true, { onRoutes: (r) => void (google = r.google), puente: { waitMs: 20_000, lapsPerMinute: 100_000 } });
    const g = await startGoogleApps(() => a.app, { linky: local, direct: false });
    cleanup.push(g.close);
    await g.file({ id: XID, title: "Plan de trabajo del área.xlsx", excel: true, xlsx: b64(plan()) });
    const admin = await bootstrapAdmin(a);
    expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.13");
    expect((await joinByBrowser(g, ana, ANA)).joined.status).toBe(200);
    const page = <T>(w: Promise<T>) => withPage(g, ana, ANA, w);
    const linked = await page(ana.req("POST", "/api/sheets", { enlace: LINK }));
    expect(linked.body).toMatchObject({ excel: true });
    const me = (await a.store.userById(user.id))!;
    const p = await page(google.sheets.prepare(me, { hoja: "plan", pestana: "plan", cambios: [{ celda: "C3", valor: 3 }] }));
    expect(await page(google.sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: true });
    const after = await workbookGrid("x.xlsx", Buffer.from((await g.drive(XID)).xlsx, "base64"));
    expect(after.find((s) => s.gid === 3)!.cells["3:3"]).toEqual({ v: 3 });
  });
});

describe("piezas del Excel de Drive", () => {
  it("compara dos versiones celda por celda en todas las pestañas y separa las fórmulas que solo se recalcularon", async () => {
    const a = await workbookGrid("a.xlsx", plan());
    const b = await workbookGrid("b.xlsx", plan({ C3: 3, E3: { f: "SUM(C3:D3)", v: 3 }, D5: 2 }));
    const d = diffBooks(a, b);
    expect(d.cells.map((x) => `${x.hoja}!${x.f}:${x.c}`)).toEqual(["Plan!3:3", "Plan!5:4"]);
    expect(d.recalculadas).toBe(1);
    const change = { celdas: [{ f: 3, c: 3, antes: { tipo: "numero", valor: 1 }, despues: { tipo: "numero", valor: 3 } }] } as Parameters<typeof checkOnly>[0];
    expect(checkOnly(change, 3, a, b)).toEqual({ ok: false, sobra: ["Plan!D5"], falta: [] });
    expect(checkOnly(change, 3, a, await workbookGrid("c.xlsx", plan({ C3: 3 })))).toMatchObject({ ok: true, verificado: ["Plan!C3: 1 → 3"] });
  });
  it("lo esperado se compara con lo que se ve, sin tildes ni mayúsculas", () => {
    expect(expectedIn({ v: "Task 598070 Tablero" }, "task 598070 TABLERO")).toBe(true);
    expect(expectedIn({ v: 3 }, "3")).toBe(true);
    expect(expectedIn({ v: { fecha: "2026-12-18" }, t: "18/12/2026" }, "18/12/2026")).toBe(true);
    expect(expectedIn(undefined, "")).toBe(true);
    expect(expectedIn({ v: 0 }, "")).toBe(false);
    expect(expectedIn({ v: "Task 1" }, "Task 2")).toBe(false);
  });
});
