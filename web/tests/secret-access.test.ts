/**
 * Auditoría de accesos a secretos en la web: tabla secret_access (solo crece, formato fijo, sin valor) en SQLite y
 * PostgreSQL; secretos del servidor (clave maestra, clave de la IA, contraseña de la base); paso de los registros
 * del CLI a la base y espera hasta que la base está abierta.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { setSecretAuditSink, type SecretAccess } from "../../agent/lib/security/secretAudit.js";
import { loadConfig } from "../server/config.js";
import { resolveMasterKey } from "../server/security/crypto.js";
import { attachSecretAccessLog, ingestSecretAccessFile, startSecretAccessLog, stopSecretAccessLog } from "../server/security/secretAccess.js";
import { SQLITE_FILE } from "../server/store/sqlite.js";
import type { NewSecretAccess } from "../server/store/types.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, rawPool } from "./stores.js";

afterEach(async () => {
  await stopSecretAccessLog();
  setSecretAuditSink(null);
  await closeTestStores();
});
afterAll(dropTestSchemas);

const VALUE = `valor-secreto-${randomBytes(12).toString("hex")}`;
const row = (over: Partial<NewSecretAccess> = {}): NewSecretAccess => ({
  userId: null,
  actor: "web",
  pid: 1234,
  secret: "azure.pat",
  action: "read",
  result: "ok",
  backend: "vault",
  at: Date.now(),
  ...over,
});

describe.each(BACKENDS)("tabla secret_access en %s", (backend) => {
  it("guarda en orden, lo más reciente primero, y no se modifica", async () => {
    const t = await openTestStore(backend);
    const u = await t.store.createUser("Persona", "p@empresa.co", "usuario");
    await t.store.addSecretAccess([row({ at: 1000, userId: u.id }), row({ at: 2000, secret: "ripor.session", action: "write", actor: "cli", pid: null })]);
    const got = await t.store.secretAccessEntries(10);
    expect(got.map((e) => [e.secret, e.action, e.actor, e.userId, e.pid])).toEqual([
      ["ripor.session", "write", "cli", null, null],
      ["azure.pat", "read", "web", u.id, 1234],
    ]);
    if (backend === "sqlite") {
      const db = new DatabaseSync(path.join(t.dir, SQLITE_FILE));
      try {
        expect(() => db.exec("UPDATE secret_access SET result = 'ok'")).toThrow(/no se modifica/);
        expect(() => db.prepare("INSERT INTO secret_access (actor, secret, action, result, backend, at) VALUES ('web', 'x', 'leak', 'ok', 'vault', 1)").run()).toThrow();
      } finally {
        db.close();
      }
    } else {
      const pool = rawPool(t.schema);
      try {
        await expect(pool.query("UPDATE secret_access SET result = 'ok'")).rejects.toThrow(/no se modifica/);
        // El nombre tiene formato fijo: un valor no cabe como nombre.
        await expect(t.store.addSecretAccess([row({ secret: `Token ${VALUE}` })])).rejects.toThrow();
      } finally {
        await pool.end();
      }
    }
  });
});

describe("secretos del servidor", () => {
  it("la clave maestra, la de la IA y la contraseña de la base quedan registradas por su origen, sin el valor", async () => {
    const seen: SecretAccess[] = [];
    setSecretAuditSink((e) => seen.push(e));
    const dir = await mkdtemp(path.join(tmpdir(), "linky-web-secrets-"));
    const master = randomBytes(32).toString("base64");
    await writeFile(path.join(dir, "master.key"), master);
    await writeFile(path.join(dir, "ai.key"), VALUE);
    await writeFile(path.join(dir, "db.pass"), VALUE);
    const env: NodeJS.ProcessEnv = {
      LINKY_WEB_DATA_DIR: dir,
      LINKY_WEB_MASTER_KEY_FILE: path.join(dir, "master.key"),
      LINKY_AI_PROVIDER: "openai",
      LINKY_AI_API_KEY_FILE: path.join(dir, "ai.key"),
      DATABASE_URL: "postgres://linky@127.0.0.1:5432/linky",
      LINKY_WEB_DATABASE_PASSWORD_FILE: path.join(dir, "db.pass"),
    };
    const config = loadConfig(env);
    expect(env.OPENAI_API_KEY).toBe(VALUE);
    expect(config.masterKeySource).toBe("file");
    expect((await resolveMasterKey(config.masterKey, config.masterKeySource)).key.toString("base64")).toBe(master);
    await expect(resolveMasterKey(randomBytes(8).toString("base64"))).rejects.toThrow(/32 bytes/);
    expect(seen.map((e) => `${e.secret} ${e.action} ${e.result} ${e.backend}`)).toEqual([
      "ai.api-key read ok file",
      "database.password read ok file",
      "web.master-key read ok file",
      "web.master-key read error env",
    ]);
    expect(JSON.stringify(seen)).not.toContain(VALUE);
    expect(JSON.stringify(seen)).not.toContain(master);
  });
});

describe.each(BACKENDS)("paso a la base en %s", (backend) => {
  it("lo registrado antes de abrir la base se escribe al abrirla; del archivo del CLI solo entran registros válidos", async () => {
    startSecretAccessLog();
    // La clave maestra se lee antes de abrir la base.
    await resolveMasterKey(randomBytes(32).toString("base64"));
    const t = await openTestStore(backend);
    const u = await t.store.createUser("Persona", "p@empresa.co", "usuario");
    await attachSecretAccessLog(t.store);
    const file = path.join(t.dir, `${randomUUID()}.secretos.jsonl`);
    const valid = { at: Date.now(), actor: "web", pid: 77, secret: "ripor.session", action: "read", result: "ok", backend: "vault" };
    const lines = [valid, { ...valid, value: VALUE }, { ...valid, secret: VALUE }, "no es json"].map((l) => (typeof l === "string" ? l : JSON.stringify(l)));
    await writeFile(file, `${lines.join("\n")}\n`);
    expect(await ingestSecretAccessFile(u.id, file)).toBe(1);
    expect(existsSync(file)).toBe(false);
    await stopSecretAccessLog();
    const got = await t.store.secretAccessEntries(10);
    expect(got.map((e) => [e.secret, e.userId, e.actor])).toEqual([
      ["ripor.session", u.id, "web"],
      ["web.master-key", null, "web"],
    ]);
    if (backend === "sqlite") {
      for (const f of readdirSync(t.dir).filter((n) => n.startsWith(SQLITE_FILE))) expect((await readFile(path.join(t.dir, f))).includes(VALUE)).toBe(false);
    }
  });
});
