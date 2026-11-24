/**
 * Servicio de secretos con auditoría: cada lectura, escritura y borrado queda registrado por nombre lógico, con
 * proceso, acción y resultado; el valor nunca aparece en el registro ni en la salida del CLI.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../agent/lib/mcp/server.js";
import { loadRiporSession, saveRiporSession, clearRiporSession } from "../agent/lib/ripor/http/session.js";
import {
  auditedSecretStore,
  fileSecretAuditSink,
  localSecretAuditFile,
  logicalSecretName,
  parseSecretAccess,
  readSecretAuditFile,
  setSecretAuditSink,
  type SecretAccess,
} from "../agent/lib/security/secretAudit.js";
import { createFakeSecretStore } from "../agent/lib/security/secretStore.js";
import { readAzurePat, saveAzurePat } from "../agent/lib/security/secrets.js";

/** Nombre de la cookie de sesión de Ripor (armado por partes: el escáner de secretos no la confunde con una real). */
const AUTH = "sb-" + "demoref" + "-auth-token";
/** Valor que no puede aparecer por casualidad en ningún registro. */
const VALUE = `synthetic-pat-${randomBytes(12).toString("hex")}`;

function capture() {
  const seen: SecretAccess[] = [];
  setSecretAuditSink((e) => seen.push(e));
  return seen;
}

afterEach(() => {
  setSecretAuditSink(null);
  delete process.env.LINKY_AZURE_PAT;
});

describe("nombres lógicos", () => {
  it("cada entrada del almacén tiene un nombre fijo; los trozos de una sesión no se auditan por separado", () => {
    expect(logicalSecretName("linky-azure-devops", "pat")).toBe("azure.pat");
    expect(logicalSecretName("linky-azure-devops", "pat:Contoso")).toBe("azure.pat:contoso");
    expect(logicalSecretName("linky-ripor", "session.meta")).toBe("ripor.session");
    expect(logicalSecretName("linky-ripor", "session.3")).toBeNull();
    expect(logicalSecretName("linky-azure-web:contoso", "session.meta")).toBe("azure.web-session:contoso");
    expect(logicalSecretName("linky-web", "master-key")).toBe("web.master-key");
    expect(logicalSecretName("linky-doctor", "probe")).toBeNull();
    // Un nombre de cuenta desconocido no entra al registro: solo el servicio.
    expect(logicalSecretName("Otro Servicio", VALUE)).toBe("other:otro-servicio");
  });

  it("un registro con campos de más (p. ej. el valor) o fuera de formato se descarta", () => {
    const ok = { at: 1, actor: "cli", pid: 10, secret: "azure.pat", action: "read", result: "ok", backend: "keyring" };
    expect(parseSecretAccess(ok)).toEqual(ok);
    expect(parseSecretAccess({ ...ok, value: VALUE })).toBeNull();
    expect(parseSecretAccess({ ...ok, secret: VALUE.toUpperCase() })).toBeNull();
    // Solo nombres de la lista fija: un valor con forma de nombre tampoco entra.
    expect(parseSecretAccess({ ...ok, secret: VALUE })).toBeNull();
    expect(parseSecretAccess({ ...ok, action: "leak" })).toBeNull();
  });
});

describe("almacén auditado", () => {
  it("registra leer, escribir y borrar con su resultado, sin el valor", async () => {
    const seen = capture();
    const store = auditedSecretStore(createFakeSecretStore());
    await store.set("linky-azure-devops", "pat:contoso", VALUE);
    expect(await store.get("linky-azure-devops", "pat:contoso")).toBe(VALUE);
    await store.delete!("linky-azure-devops", "pat:contoso");
    expect(await store.get("linky-azure-devops", "pat:contoso")).toBeNull();
    expect(seen.map((e) => [e.secret, e.action, e.result])).toEqual([
      ["azure.pat:contoso", "write", "ok"],
      ["azure.pat:contoso", "read", "ok"],
      ["azure.pat:contoso", "delete", "ok"],
      ["azure.pat:contoso", "read", "missing"],
    ]);
    expect(seen.every((e) => e.actor === "cli" && e.pid === process.pid && e.backend === "session")).toBe(true);
    expect(JSON.stringify(seen)).not.toContain(VALUE);
    // Envolver dos veces no duplica registros.
    expect(auditedSecretStore(store)).toBe(store);
  });

  it("un fallo del almacén queda como error y se propaga", async () => {
    const seen = capture();
    const broken = auditedSecretStore({
      backend: "keyring",
      set: async () => {
        throw new Error("llavero bloqueado");
      },
      get: async () => null,
    });
    await expect(broken.set("linky-ripor", "session.meta", VALUE)).rejects.toThrow("llavero bloqueado");
    expect(seen).toMatchObject([{ secret: "ripor.session", action: "write", result: "error", backend: "keyring" }]);
  });

  it("una sesión de Ripor troceada cuenta una vez por operación", async () => {
    const seen = capture();
    const store = auditedSecretStore(createFakeSecretStore());
    const cookies = { [AUTH]: `${VALUE}${"x".repeat(2500)}` };
    await saveRiporSession({ cookies, savedAt: new Date().toISOString(), source: "paste" }, store);
    expect((await loadRiporSession(store))?.cookies).toEqual(cookies);
    await clearRiporSession(store);
    expect(seen.map((e) => `${e.secret} ${e.action} ${e.result}`)).toEqual(["ripor.session write ok", "ripor.session read ok", "ripor.session delete ok"]);
    expect(JSON.stringify(seen)).not.toContain(VALUE);
  });

  it("el PAT de Azure por variable de entorno o por almacén queda registrado", async () => {
    const seen = capture();
    process.env.LINKY_AZURE_PAT = VALUE;
    expect(await readAzurePat()).toBe(VALUE);
    delete process.env.LINKY_AZURE_PAT;
    const store = createFakeSecretStore();
    await saveAzurePat(VALUE, { store });
    expect(await readAzurePat({ store })).toBe(VALUE);
    expect(seen.map((e) => `${e.secret} ${e.action} ${e.result} ${e.backend}`)).toEqual([
      "azure.pat read ok env",
      "azure.pat write ok session",
      "azure.pat read ok session",
    ]);
    expect(JSON.stringify(seen)).not.toContain(VALUE);
  });
});

describe("registro en archivo", () => {
  it("escribe JSONL sin el valor y rota al pasar el tamaño", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "linky-secret-audit-"));
    const file = path.join(dir, "access-log.jsonl");
    setSecretAuditSink(fileSecretAuditSink(file, 400));
    const store = auditedSecretStore(createFakeSecretStore());
    for (let i = 0; i < 6; i++) await store.set("linky-azure-devops", "pat", VALUE);
    const entries = await readSecretAuditFile(file);
    expect(entries.length).toBeGreaterThan(0);
    expect(existsSync(`${file}.1`)).toBe(true);
    expect((await readSecretAuditFile(`${file}.1`)).length + entries.length).toBe(6);
    for (const f of [file, `${file}.1`]) expect(await readFile(f, "utf8")).not.toContain(VALUE);
  });
});

describe("CLI y MCP", () => {
  it("cada proceso registra sus accesos (cli por defecto, mcp al lanzarlo el servidor MCP) y secrets audit los muestra", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "linky-secret-cli-"));
    const cookie = `${AUTH}=${VALUE}`;
    // Sin LINKY_SECRET_AUDIT_FILE: el registro va al directorio de datos de Linky (aquí, uno temporal).
    const env = { LINKY_DATA_DIR: dataDir, LINKY_SECRET_AUDIT_FILE: "", LINKY_SECRET_BACKEND: "session", LINKY_RIPOR_COOKIE: cookie };
    const viaMcp = await runCli(["ripor", "session"], 120_000, { env });
    const viaCli = await runCli(["ripor", "session"], 120_000, { env: { ...env, LINKY_SECRET_ACTOR: "cli" } });
    expect(viaMcp.code).toBe(0);
    expect(viaCli.code).toBe(0);
    const audit = await runCli(["secrets", "audit", "--limit", "10"], 120_000, { env });
    expect(audit.code).toBe(0);
    const out = JSON.parse(audit.stdout) as { archivo: string; accesos: Array<{ actor: string; secret: string; action: string; result: string; backend: string }> };
    expect(out.archivo).toBe(localSecretAuditFile(dataDir));
    expect(out.accesos.map((e) => `${e.actor} ${e.secret} ${e.action} ${e.result} ${e.backend}`)).toEqual([
      "cli ripor.session read ok env",
      "mcp ripor.session read ok env",
    ]);
    for (const text of [viaMcp.stdout, viaMcp.stderr, viaCli.stdout, viaCli.stderr, audit.stdout, readFileSync(out.archivo, "utf8")]) {
      expect(text).not.toContain(VALUE);
    }
  }, 120_000);
});
