import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { tempDir } from "./support/tempDir.js";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createVaultSecretStore, openSecret, parseVaultKey, sealSecret } from "../agent/lib/security/vaultStore.js";

describe("bóveda cifrada de secretos", () => {
  it("guarda cifrado, lee y borra", async () => {
    const dir = await tempDir("linky-vault-");
    const file = path.join(dir, "vault.json");
    const store = createVaultSecretStore(randomBytes(32), file);
    await store.set("linky-azure-devops", "pat", "synthetic-secret-value");
    expect(await readFile(file, "utf8")).not.toContain("synthetic-secret-value");
    expect(await store.get("linky-azure-devops", "pat")).toBe("synthetic-secret-value");
    await store.delete!("linky-azure-devops", "pat");
    expect(await store.get("linky-azure-devops", "pat")).toBeNull();
  });

  it("la primera escritura crea la carpeta de la bóveda (no se queda esperando el candado)", async () => {
    const dir = await tempDir("linky-vault-");
    const store = createVaultSecretStore(randomBytes(32), path.join(dir, "secrets", "vault.json"));
    await store.set("linky-ripor", "session.meta", "{}");
    expect(await store.get("linky-ripor", "session.meta")).toBe("{}");
  });

  it("otra clave no puede leerla y un valor no sirve bajo otro nombre", () => {
    const key = randomBytes(32);
    const sealed = sealSecret(key, "a::b", "x");
    expect(() => openSecret(randomBytes(32), "a::b", sealed)).toThrow();
    expect(() => openSecret(key, "otro::nombre", sealed)).toThrow();
    expect(openSecret(key, "a::b", sealed)).toBe("x");
  });

  it("una entrada cifrada con otra clave se lee como ausente (hay que volver a conectar) y al guardarla solo cambia esa", async () => {
    const dir = await tempDir("linky-vault-");
    const file = path.join(dir, "vault.json");
    await createVaultSecretStore(randomBytes(32), file).set("linky-azure-devops", "pat", "de-la-clave-anterior");
    const now = createVaultSecretStore(randomBytes(32), file);
    await now.set("linky-ripor", "session", "de-la-clave-actual");
    expect(await now.get("linky-azure-devops", "pat")).toBeNull();
    await now.set("linky-azure-devops", "pat", "nuevo");
    expect(await now.get("linky-azure-devops", "pat")).toBe("nuevo");
    expect(await now.get("linky-ripor", "session")).toBe("de-la-clave-actual");
  });

  it("rechaza claves que no son de 32 bytes", () => {
    expect(parseVaultKey(undefined)).toBeNull();
    expect(() => parseVaultKey(Buffer.alloc(16).toString("base64"))).toThrow();
  });
});
