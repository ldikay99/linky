/**
 * El panel de Azure desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor y el CLI reales y un
 * Azure en memoria que guarda lo que se escribe: ver lo propio, plegar, filtrar, cambiar en el sitio con deshacer,
 * arrastrar en el tablero, el detalle y lo que sale de ahí (chat, automatizaciones). Sin Chrome ni Edge se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createFakeAzure, DEMO_OTHER, DEMO_PROJECT } from "../../agent/lib/azure/fakeHttp.js";
import { shiftYmd, todayYmd } from "../../agent/lib/planning/dates.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { ME, ORG } from "./e2e/fakes.js";
import { choose, freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const PAT = "e".repeat(52);
/** Segunda organización de la misma persona, sin sprints y con un item del mismo número que uno de la principal. */
const OTHER = { name: "AliadaOrg", url: "https://dev.azure.com/AliadaOrg" };
const ANA = { displayName: "Ana Pérez", uniqueName: "ana@ejemplo.com" };
const LUIS = { displayName: "Luis Gómez", uniqueName: "luis@ejemplo.com" };
const YO = { displayName: ME.displayName, uniqueName: ME.mail };
const TODAY = todayYmd();
const SPRINTS = [
  { name: "Sprint 20", start: shiftYmd(TODAY, -24), finish: shiftYmd(TODAY, -11) },
  { name: "Sprint 21", start: shiftYmd(TODAY, -10), finish: shiftYmd(TODAY, 9) },
  { name: "Sprint 22", start: shiftYmd(TODAY, 10), finish: shiftYmd(TODAY, 24) },
];

/** Azure en memoria por HTTP: lo que el CLI escribe en una llamada se ve en la siguiente. */
async function startAzure() {
  const fake = createFakeAzure({ org: ORG, iterations: SPRINTS });
  fake.items.clear();
  const at = (d: string) => `${d}T12:00:00Z`;
  const common = { "System.TeamProject": DEMO_PROJECT, "System.IterationPath": `${DEMO_PROJECT}\\Sprint 21`, "System.AreaPath": `${DEMO_PROJECT}\\Datos` };
  const hu = (id: number, title: string, who: object, state: string, tasks: Array<[number, string, object, string, number, number, number, string?]>) => {
    fake.items.set(id, {
      id,
      rev: 3,
      fields: { ...common, "System.WorkItemType": "User Story", "System.Title": title, "System.State": state, "System.AssignedTo": who, "System.CreatedBy": LUIS, "System.Tags": "DAVIS DIAZ", "System.Description": "<div>Las personas del área necesitan ver en un solo lugar el estado de cada solicitud y cuánto lleva abierta.</div>" },
      relations: tasks.map((t) => ({ rel: "System.LinkTypes.Hierarchy-Forward", url: `${ORG}/_apis/wit/workItems/${t[0]}` })),
    });
    for (const [tid, name, owner, st, day, estimated, done, tag] of tasks) {
      const d = shiftYmd(TODAY, day);
      fake.items.set(tid, {
        id: tid,
        rev: 2,
        fields: {
          ...common,
          "System.WorkItemType": "Task",
          "System.Title": name,
          "System.State": st,
          "System.AssignedTo": owner,
          "System.Parent": id,
          "System.Tags": `DAVIS DIAZ${tag ? `; ${tag}` : ""}`,
          "System.CreatedBy": YO,
          "System.Description": "<div>Se agrupan las solicitudes por canal y por semana.</div><div>Incluye las que siguen abiertas.</div>",
          "Microsoft.VSTS.Common.Activity": "Development",
          "Custom.SubActividad": "Construcción",
          "Microsoft.VSTS.Scheduling.OriginalEstimate": estimated,
          "Microsoft.VSTS.Scheduling.CompletedWork": done,
          "Microsoft.VSTS.Scheduling.StartDate": at(d),
          "Microsoft.VSTS.Scheduling.TargetDate": at(d),
        },
        relations: [
          { rel: "System.LinkTypes.Hierarchy-Reverse", url: `${ORG}/_apis/wit/workItems/${id}` },
          { rel: "AttachedFile", url: `${ORG}/_apis/wit/attachments/x`, attributes: { name: "consulta-por-canal.png" } } as never,
        ],
      });
    }
  };
  hu(7100, "Tablero de solicitudes por canal", YO, "En Curso", [
    [7101, "Diseñar el modelo de datos del tablero", YO, "Entregado", -6, 4, 4],
    [7102, "Construir la consulta de solicitudes por canal", YO, "En Curso", -2, 6, 3, "Consulta"],
    [7103, "Publicar el tablero en el espacio del equipo", YO, "En Planeación", 1, 3, 0],
    [7104, "Validar los totales con el área de servicio", ANA, "En Planeación", 2, 2, 0],
  ]);
  hu(7200, "Alertas de solicitudes por vencer", ANA, "En Curso", [
    [7201, "Definir los umbrales de cada alerta", ANA, "Entregado", -5, 3, 3],
    [7202, "Programar el envío diario de alertas", ANA, "En Curso", 0, 5, 2],
    [7203, "Probar las alertas con datos reales", LUIS, "En Planeación", 3, 4, 0, "Pruebas"],
  ]);
  hu(7300, "Histórico mensual para el comité", LUIS, "Nuevo", [
    [7301, "Consolidar los cierres de los últimos seis meses", LUIS, "En Planeación", -1, 6, 0],
    [7302, "Preparar la presentación del comité", YO, "En Planeación", 4, 3, 0],
  ]);

  const ally = createFakeAzure({ org: OTHER.url, iterations: [] });
  ally.items.clear();
  ally.items.set(7102, {
    id: 7102,
    rev: 1,
    relations: [],
    fields: { "System.WorkItemType": "Task", "System.TeamProject": DEMO_OTHER, "System.IterationPath": DEMO_OTHER, "System.AreaPath": DEMO_OTHER, "System.Title": "Entregar el inventario de la aliada", "System.State": "En Planeación", "System.AssignedTo": YO, "System.CreatedBy": YO, "System.Tags": "Inventario", "Microsoft.VSTS.Scheduling.OriginalEstimate": 4, "Microsoft.VSTS.Scheduling.TargetDate": at(shiftYmd(TODAY, 2)) },
  });
  const people = [YO, ANA, LUIS].map((p, i) => ({ id: `0f6c1d2e-0000-4000-8000-00000000000${i}`, providerDisplayName: p.displayName, properties: { Mail: { $value: p.uniqueName }, Account: { $value: p.uniqueName } } }));
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url!, "https://dev.azure.com");
    const json = (v: unknown) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
    const p = decodeURIComponent(url.pathname);
    if (p.endsWith("/_apis/projects")) return json({ value: p.startsWith(`/${OTHER.name}/`) ? [{ name: DEMO_OTHER }] : [{ name: DEMO_PROJECT }] });
    if (p.endsWith("/_apis/wit/workitemtypes")) return json({ value: [{ name: "Task" }, { name: "User Story" }] });
    if (p.endsWith("/_apis/connectionData")) return json({ authenticatedUser: { id: people[0].id, providerDisplayName: YO.displayName, properties: { Account: { $value: YO.uniqueName } } } });
    if (p.endsWith("/_apis/identities")) {
      const q = (url.searchParams.get("filterValue") ?? "").toLowerCase();
      return json({ value: people.filter((x) => [x.providerDisplayName, x.properties.Mail.$value].some((v) => v.toLowerCase() === q)) });
    }
    if (/\/comments$/.test(p)) return json({ comments: p.includes("/7102/") ? [{ text: "<div>La consulta ya trae los canales; faltan los filtros por fecha.</div>", createdBy: { displayName: ANA.displayName }, createdDate: at(shiftYmd(TODAY, -1)) }] : [] });
    const r = await (p.startsWith(`/${OTHER.name}/`) ? ally : fake).fetch(url, { method: req.method, ...(body ? { body: body.replaceAll("@Me", `'${YO.uniqueName}'`) } : {}) });
    res.writeHead(r.status, { "content-type": "application/json" }).end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return { fake, ally, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(() => ui?.close(), 120_000);

describe("panel de Azure (navegador sin ventana)", () => {
  it("lo mío primero, se pliega y filtra, se cambia en el sitio y en el tablero, y el detalle trae todo", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Panel de Azure: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const azure = await startAzure();
    const net = { LINKY_TEST_NET_MAP: JSON.stringify({ "https://dev.azure.com": azure.url, "https://vssps.dev.azure.com": azure.url }), NODE_OPTIONS: `--import=${GUARD}` };
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, {
      staticDir: ui!.dist,
      workspaces: (base) => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, ...net } }) }),
    });
    const admin = await bootstrapAdmin(a);
    const me = await addMember(a, admin, ME.mail, ME.displayName, undefined, { role: "lider", teamTag: "DAVIS DIAZ" });
    for (const p of [ANA, LUIS]) await addMember(a, admin, p.uniqueName, p.displayName, undefined, { leaderId: me.user.id });
    expect((await me.browser.req("POST", "/api/connectors/azure", { organizationUrl: ORG, pat: PAT, primary: true })).status).toBe(200);
    const span = { start: "08:30", end: "18:00" };
    const profile = { organizationUrl: ORG, project: DEMO_PROJECT, occupation: "Analista de datos", projectContext: "Tableros del área", assignedDisplayName: ME.displayName, mondayToThursday: span, friday: { start: "08:00", end: "17:00" }, lunchStart: "12:45", lunchEnd: "13:45", huCreation: "user_or_ai_with_approval", taskClose: "same_user", huClose: "same_user" };
    const saved = await me.browser.req("POST", "/api/onboarding/profile", profile);
    expect(saved.status, saved.raw).toBe(200);
    expect((await me.browser.req("POST", "/api/connectors/azure", { organizationUrl: OTHER.url, pat: PAT, primary: false })).status).toBe(200);
    await a.store.updateUser(me.user.id, { onboarded: true });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());

    const errors: string[] = [];
    const enter = async (viewport: { width: number; height: number }) => {
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport, hasTouch: viewport.width < 500 });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Correo").fill(ME.mail);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      return page;
    };
    const openPanel = async (page: Page) => {
      if (page.viewportSize()!.width < 860) await page.getByRole("button", { name: "Abrir barra lateral" }).click();
      await page.getByRole("button", { name: "Azure" }).first().click();
      const panel = page.getByRole("dialog", { name: "Azure", exact: true });
      await panel.getByText("Tablero de solicitudes por canal").first().waitFor();
      return panel;
    };

    const page = await enter({ width: 1440, height: 900 });
    const panel = await openPanel(page);
    const item = (id: number) => panel.locator(`[data-item="${id}"]`);
    const hu = (id: number) => panel.getByRole("region", { name: `HU ${id}` });

    // Abre con lo mío; quien tiene equipo pasa a ver a todas las personas.
    const person = panel.getByRole("combobox", { name: "Persona", exact: true });
    expect(await person.innerText()).toContain("Yo");
    expect(await hu(7200).count()).toBe(0);
    await choose(person, "Todas las personas");
    // La cuenta conectada y todo el equipo; las HU con algo mío pendiente llegan abiertas y las demás plegadas.
    expect(await panel.getByText(ME.mail).isVisible()).toBe(true);
    await item(7102).waitFor();
    expect(await item(7202).count()).toBe(0);
    expect(await hu(7200).innerText()).toContain("1 de 3 entregadas");
    expect(await item(7102).getByRole("combobox", { name: /Persona/ }).innerText()).toMatch(/\bYo$/);
    await shot(page, "linky-azure-16-1-lista");
    await hu(7200).getByRole("button", { name: "Desplegar HU 7200" }).click();
    await item(7202).waitFor();
    await panel.getByRole("button", { name: "Plegar todo" }).click();
    expect(await item(7102).count()).toBe(0);
    await panel.getByRole("button", { name: "Desplegar todo" }).click();
    await item(7301).waitFor();

    // Solo lo mío, y luego solo lo atrasado.
    await choose(person, "Yo");
    await item(7104).waitFor({ state: "detached" });
    expect(await item(7302).isVisible()).toBe(true);
    await panel.getByRole("button", { name: /Atrasadas/ }).click();
    await item(7103).waitFor({ state: "detached" });
    expect(await item(7102).isVisible()).toBe(true);
    await panel.getByRole("button", { name: "Limpiar" }).click();

    // De rutina: se aplica de una vez y se puede deshacer.
    await choose(item(7103).getByRole("combobox", { name: "Estado de #7103" }), "En curso");
    await panel.getByText("#7103 pasó a «En curso».").waitFor();
    expect(azure.fake.items.get(7103)!.fields["System.State"]).toBe("En Curso");
    await shot(page, "linky-azure-16-2-cambio-en-el-sitio");

    // Entregar no es de rutina: muestra antes cómo quedaría.
    await item(7102).getByRole("combobox", { name: "Estado de #7102" }).click();
    await shot(page, "linky-azure-16-3-lista-de-estados");
    // Escape cierra la lista, no el panel.
    await page.keyboard.press("Escape");
    expect(await page.getByRole("listbox").count()).toBe(0);
    expect(await panel.isVisible()).toBe(true);
    await item(7102).getByRole("combobox", { name: "Estado de #7102" }).press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const changes = page.getByRole("dialog", { name: "Cambios en Azure" });
    await changes.getByText(/Así quedaría en Azure/).waitFor();
    await shot(page, "linky-azure-16-4-propuesta");
    await changes.getByRole("button", { name: "Cancelar" }).click();
    await changes.waitFor({ state: "detached" });
    expect(azure.fake.items.get(7102)!.fields["System.State"]).toBe("En Curso");
    expect(await item(7102).getByRole("combobox", { name: "Estado de #7102" }).innerText()).toContain("En curso");

    // Las horas, en el sitio: Escape las deja igual sin cerrar el panel.
    await item(7102).getByRole("button", { name: /Horas de #7102/ }).click();
    await panel.getByLabel("Horas completadas", { exact: true }).fill("5");
    await page.keyboard.press("Escape");
    expect(await item(7102).getByRole("button", { name: "Horas de #7102: 3 de 6" }).isVisible()).toBe(true);

    // El tablero: arrastrar cambia el estado.
    await panel.getByRole("button", { name: "Tablero", exact: true }).click();
    await choose(person, "Todas las personas");
    await item(7202).waitFor();
    await shot(page, "linky-azure-16-5-tablero");
    await item(7302).dragTo(panel.getByRole("region", { name: "En curso" }));
    await panel.getByText("#7302 pasó a «En curso».").waitFor();
    expect(azure.fake.items.get(7302)!.fields["System.State"]).toBe("En Curso");
    await panel.getByRole("button", { name: "Deshacer" }).click();
    // Devolverla a planeación es de rutina; si trae un aviso, se muestra la propuesta.
    const back = changes.getByRole("button", { name: "Aplicar en Azure" });
    await Promise.race([back.waitFor().then(() => back.click()), panel.getByText("#7302 pasó a «Planeado».").waitFor()]).catch(() => undefined);
    await expect.poll(() => azure.fake.items.get(7302)!.fields["System.State"], { timeout: 30_000 }).toBe("En Planeación");

    // El detalle, con comentarios, campos y lo que Linky puede hacer.
    await panel.getByRole("button", { name: "Lista", exact: true }).click();
    await item(7102).getByRole("button", { name: /Construir la consulta/ }).click();
    const detail = page.getByRole("dialog", { name: "Detalle de #7102" });
    await detail.getByText("faltan los filtros por fecha").waitFor();
    expect(await detail.innerText()).toContain("Incluye las que siguen abiertas.");
    expect(await detail.getByText("consulta-por-canal.png").isVisible()).toBe(true);
    await shot(page, "linky-azure-16-6-detalle");
    await page.keyboard.press("Escape");
    await detail.waitFor({ state: "detached" });

    // Varias a la vez: la barra de acciones.
    await item(7102).getByRole("checkbox").check();
    await item(7103).getByRole("checkbox").check();
    const bar = panel.getByRole("toolbar", { name: "Acciones sobre lo elegido" });
    expect(await bar.innerText()).toContain("2 elegidos");
    await bar.getByRole("button", { name: "Con Linky" }).click();
    await page.getByRole("menuitem", { name: /Qué falta para entregarlas/ }).waitFor();
    await shot(page, "linky-azure-16-7-seleccion");
    await page.keyboard.press("Escape");
    await bar.getByRole("button", { name: "Quitar selección" }).click();

    // Por persona, y la preferencia queda para la próxima vez.
    await choose(panel.getByRole("combobox", { name: "Agrupar" }), "Por persona");
    await panel.getByRole("region", { name: ANA.displayName }).waitFor();
    await shot(page, "linky-azure-16-8-por-persona");
    await page.reload();
    const again = await openPanel(page);
    await again.getByRole("region", { name: ANA.displayName }).waitFor();

    // Los demás proyectos: todos juntos, y uno de otra organización con un item del mismo número.
    const where = again.getByRole("combobox", { name: "Proyecto", exact: true });
    await choose(where, "Todos los proyectos");
    await again.getByRole("region", { name: `Proyectos de ${OTHER.name}` }).waitFor();
    expect(await again.getByText("Entregar el inventario de la aliada").isVisible()).toBe(true);
    await shot(page, "linky-azure-16-11-todos-los-proyectos");
    await again.getByRole("region", { name: `Proyectos de ${OTHER.name}` }).getByRole("button").click();
    const theirs = again.locator('[data-item="7102"]');
    await theirs.getByText("Entregar el inventario de la aliada").waitFor();
    expect(await again.getByText("Construir la consulta").count()).toBe(0);
    await shot(page, "linky-azure-16-12-otra-organizacion");
    await choose(theirs.getByRole("combobox", { name: "Estado de #7102" }), "En curso");
    await again.getByText("#7102 pasó a «En curso».").waitFor();
    expect(azure.ally.items.get(7102)!.fields["System.State"]).toBe("En Curso");
    expect(azure.ally.writes().length).toBe(1);
    expect(azure.fake.writes().some((w) => /workitems\/7102/i.test(w.path))).toBe(false);
    await theirs.getByRole("checkbox").check();
    // Programar y pedir usan solo el número: no se ofrecen fuera de la organización principal.
    expect(await again.getByRole("toolbar", { name: "Acciones sobre lo elegido" }).getByRole("button", { name: "Programar" }).count()).toBe(0);
    await again.getByRole("button", { name: "Quitar selección" }).click();
    await choose(where, new RegExp(DEMO_PROJECT));
    await again.getByText("Tablero de solicitudes por canal").first().waitFor();

    // En el celular.
    const phone = await enter({ width: 390, height: 844 });
    const small = await openPanel(phone);
    await small.locator('[data-item="7102"]').waitFor();
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await shot(phone, "linky-azure-16-9-celular");
    await small.locator('[data-item="7102"]').getByRole("button", { name: /Construir la consulta/ }).click();
    await phone.getByRole("dialog", { name: "Detalle de #7102" }).getByText("faltan los filtros por fecha").waitFor();
    await shot(phone, "linky-azure-16-10-celular-detalle");
    expect(errors).toEqual([]);
  }, 300_000);
});
