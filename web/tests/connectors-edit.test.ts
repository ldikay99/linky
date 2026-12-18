/**
 * Editar lo conectado, no solo desconectarlo: cambiar el token de una organización de Azure (se prueba antes de reemplazar
 * el guardado y, si falla, el anterior sigue sirviendo), cambiar la principal sin pegar otra vez el token, una organización
 * que no responde, y los datos de una cuenta del área (nombre y correo). Rutas reales y CLI real; Azure es un servidor
 * simulado al que el CLI llega por tests/e2e/net-guard.mjs, que bloquea cualquier otro destino.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import type { Connector } from "../shared/protocol.js";
import { cleanup, runCleanup, walk } from "./e2e/day.js";
import { A1, A2, B1, B2, MALO, ORG_A, ORG_B, startAzure } from "./e2e/azureTokens.js";
import { bootstrapAdmin, addMember, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

describe.each(BACKENDS)("editar lo conectado (%s)", (backend) => {
  it("Azure: cambiar el token se prueba antes de reemplazar, cambiar la principal no pide el token y una organización que no responde no pierde el suyo", async () => {
    const azure = await startAzure();
    const net = { LINKY_TEST_NET_MAP: JSON.stringify({ "https://dev.azure.com": azure.url, "https://vssps.dev.azure.com": azure.url }), NODE_OPTIONS: `--import=${GUARD}` };
    const a = await makeApp(backend, "multi", {}, undefined, false, { workspaces: (base) => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, ...net } }) }) });
    const admin = await bootstrapAdmin(a);
    const { browser: person } = await addMember(a, admin, "persona.azure@empresa.co", "Persona Azure");
    const orgs = async () => ((await person.req("GET", "/api/connectors/azure?force=1")).body as unknown as Connector).orgs!;
    const org = async (url: string) => (await orgs()).find((o) => o.organizationUrl === url)!;

    expect((await person.req("POST", "/api/connectors/azure", { organizationUrl: ORG_A, pat: A1, primary: true })).status).toBe(200);
    expect((await person.req("POST", "/api/connectors/azure", { organizationUrl: ORG_B, pat: B1, primary: false })).status).toBe(200);
    expect((await orgs()).map((o) => [o.name, o.primary, o.state])).toEqual(
      expect.arrayContaining([
        ["OrgUno", true, "connected"],
        ["OrgDos", false, "connected"],
      ]),
    );

    // Hacer principal: sin token, solo organizaciones ya conectadas, con auditoría.
    const unknown = await person.req("POST", "/api/connectors/azure/primary", { organizationUrl: "https://dev.azure.com/NoConectada" });
    expect(unknown.status).toBe(422);
    expect((await person.req("POST", "/api/connectors/azure/primary", { organizationUrl: "https://ejemplo.com/x" })).status).toBe(400);
    expect((await person.req("POST", "/api/connectors/azure/primary", { organizationUrl: ORG_B })).status).toBe(200);
    expect((await org(ORG_B)).primary).toBe(true);
    expect((await org(ORG_A)).primary).toBe(false);
    expect((await orgs()).filter((o) => o.state !== "connected")).toEqual([]);

    // Un token que Azure no acepta no toca el guardado: el anterior sigue sirviendo y todo queda como estaba.
    const rejected = await person.req("POST", "/api/connectors/azure", { organizationUrl: ORG_A, pat: MALO, primary: false });
    expect(rejected.status).toBe(422);
    expect(String(rejected.body.error)).toMatch(/token/i);
    azure.used.OrgUno.length = 0;
    expect((await org(ORG_A)).state).toBe("connected");
    expect(azure.used.OrgUno.length).toBeGreaterThan(0);
    expect(azure.used.OrgUno.every((t) => t === A1)).toBe(true);
    expect((await org(ORG_B)).primary).toBe(true);

    // Con uno bueno se reemplaza (y la principal no cambia). Desde entonces solo sirve el nuevo.
    azure.accepts.OrgUno.add(A2);
    expect((await person.req("POST", "/api/connectors/azure", { organizationUrl: ORG_A, pat: A2, primary: false })).status).toBe(200);
    azure.accepts.OrgUno.delete(A1);
    azure.used.OrgUno.length = 0;
    expect((await org(ORG_A)).state).toBe("connected");
    expect(azure.used.OrgUno.every((t) => t === A2)).toBe(true);
    expect((await org(ORG_B)).primary).toBe(true);
    azure.accepts.OrgDos.add(B2);
    expect((await person.req("POST", "/api/connectors/azure", { organizationUrl: ORG_B, pat: B2, primary: true })).status).toBe(200);
    expect((await org(ORG_B)).primary).toBe(true);

    // Si Azure no contesta, el token sigue guardado: «No respondió», no desconectado; al volver, conectado.
    azure.down.add("OrgDos");
    const silent = await org(ORG_B);
    expect(silent.state).toBe("unanswered");
    azure.down.delete("OrgDos");
    expect((await org(ORG_B)).state).toBe("connected");

    // Desconectar la principal deja a otra como principal.
    expect((await person.req("POST", "/api/connectors/azure/disconnect", { organizationUrl: ORG_B })).status).toBe(200);
    const left = await orgs();
    expect(left.map((o) => [o.name, o.primary])).toEqual([["OrgUno", true]]);

    // Ningún token queda en claro (archivos, base, bóveda) ni vuelve al cliente.
    for (const t of [A1, A2, B1, B2, MALO]) for (const f of walk(a.t.dir)) expect(readFileSync(f).includes(t), `${t.slice(0, 1)} en ${f}`).toBe(false);
    const audit = ((await admin.req("GET", "/api/admin/audit")).body as unknown as Array<{ action: string; detail?: string }>).filter((e) => e.action.startsWith("connector.azure.primary")).map((e) => `${e.action} ${e.detail}`);
    expect(audit.reverse()).toEqual(["connector.azure.primary error", "connector.azure.primary ok"]);
  }, 240_000);

  it("Cuentas del área: el administrador cambia nombre y correo, el correo no se repite y todo queda auditado", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { user } = await addMember(a, admin, "ana@empresa.co", "Ana Pérez");
    await addMember(a, admin, "luis@empresa.co", "Luis Gómez");

    const renamed = await admin.req("PATCH", `/api/admin/users/${user.id}`, { name: "Ana María Pérez", email: "ana.perez@empresa.co" });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: "Ana María Pérez", email: "ana.perez@empresa.co" });
    expect((await a.store.userByEmail("ana@empresa.co"))).toBeNull();
    expect((await admin.req("PATCH", `/api/admin/users/${user.id}`, { email: "luis@empresa.co" })).body.error).toBe(MSG.emailTaken);
    expect((await admin.req("PATCH", `/api/admin/users/${user.id}`, { email: "no-es-correo" })).status).toBe(400);
    expect((await admin.req("PATCH", `/api/admin/users/${user.id}`, { name: "   " })).status).toBe(400);
    // Repetir el mismo correo no choca consigo misma.
    expect((await admin.req("PATCH", `/api/admin/users/${user.id}`, { email: "Ana.Perez@empresa.co" })).status).toBe(200);
    expect((await a.store.userById(user.id))?.email).toBe("ana.perez@empresa.co");
    const audit = ((await admin.req("GET", "/api/admin/audit")).body as unknown as Array<{ action: string; detail?: string }>).filter((e) => e.action === "admin.user.updated").map((e) => e.detail ?? "");
    expect(audit.some((d) => d.includes("nombre") && d.includes("correo"))).toBe(true);
  }, 120_000);
});
