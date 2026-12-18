/** Módulos compartidos del núcleo: archivos JSON locales, fechas, argumentos del CLI y errores sin datos sensibles. */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getJournal } from "../agent/lib/apply/idempotency.js";
import { argvHelpers, dateArg } from "../agent/lib/cli/args.js";
import { assertYmd, daysBetweenYmd, parseYmd, shiftYmd, todayYmd, ymdInTimeZone } from "../agent/lib/planning/dates.js";
import { loadRiporJournal } from "../agent/lib/ripor/journal.js";
import { errorLine, safeErrorText } from "../agent/lib/security/redact.js";
import { createVaultSecretStore } from "../agent/lib/security/vaultStore.js";
import { MissingFileError, readJsonFile, readJsonFileOr, writePrivateJson } from "../agent/lib/storage/jsonFile.js";
import { tempDir } from "./support/tempDir.js";

describe("archivos JSON locales", () => {
  it("lee sin BOM, usa el valor por defecto solo si el archivo no existe", async () => {
    const dir = await tempDir("linky-json-");
    const file = path.join(dir, "a.json");
    expect(await readJsonFileOr(file, { vacio: true })).toEqual({ vacio: true });
    await expect(readJsonFile(file)).rejects.toBeInstanceOf(MissingFileError);
    await writeFile(file, '﻿{"x":1}', "utf8");
    expect(await readJsonFile(file)).toEqual({ x: 1 });
  });

  it("un archivo dañado es un error con la ruta, nunca un registro vacío", async () => {
    const dir = await tempDir("linky-json-");
    const file = path.join(dir, "a.json");
    await writeFile(file, '{"records": [', "utf8");
    await expect(readJsonFileOr(file, {})).rejects.toThrow(/a\.json no es JSON válido/);
  });

  it("escribe atómico y sin dejar temporales; crea la carpeta", async () => {
    const dir = await tempDir("linky-json-");
    const file = path.join(dir, "sub", "b.json");
    await writePrivateJson(file, { a: 1 });
    await writePrivateJson(file, { a: 2 }, { space: 0 });
    expect(await readFile(file, "utf8")).toBe('{"a":2}');
    expect(await readdir(path.dirname(file))).toEqual(["b.json"]);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("journal e idempotencia dañados bloquean (fail-closed) en lugar de permitir repetir escrituras", async () => {
    const dataDir = await tempDir("linky-journal-");
    await writeFile(path.join(dataDir, "ripor-journal.json"), "{roto", "utf8");
    await expect(loadRiporJournal(dataDir)).rejects.toThrow(/no es JSON válido/);
    await writeFile(path.join(dataDir, "ripor-journal.json"), '{"no":"lista"}', "utf8");
    await expect(loadRiporJournal(dataDir)).rejects.toThrow(/no es una lista/);
    await writeFile(path.join(dataDir, "idempotency.json"), "{roto", "utf8");
    await expect(getJournal("k", dataDir)).rejects.toThrow(/no es JSON válido/);
  });

  it("una bóveda dañada no se sobrescribe al guardar otro secreto", async () => {
    const dir = await tempDir("linky-vault-");
    const file = path.join(dir, "vault.json");
    await writeFile(file, "{roto", "utf8");
    const vault = createVaultSecretStore(Buffer.alloc(32, 7), file);
    await expect(vault.set("svc", "cuenta", "valor-sintetico")).rejects.toThrow(/no es JSON válido/);
    expect(await readFile(file, "utf8")).toBe("{roto");
  });
});

describe("fechas", () => {
  const prevTz = process.env.LINKY_TZ;
  afterEach(() => {
    if (prevTz === undefined) delete process.env.LINKY_TZ;
    else process.env.LINKY_TZ = prevTz;
  });

  it("hoy en la zona de la jornada (LINKY_TZ), no en la del equipo", () => {
    const at = Date.parse("2026-11-24T03:00:00Z");
    delete process.env.LINKY_TZ;
    expect(todayYmd(at)).toBe("2026-11-23");
    process.env.LINKY_TZ = "UTC";
    expect(todayYmd(at)).toBe("2026-11-24");
    expect(ymdInTimeZone(at, "Asia/Tokyo")).toBe("2026-11-24");
  });

  it("valida formato y calendario; calcula días", () => {
    expect(() => assertYmd("2026-1-5", "--date")).toThrow(/--date inválida/);
    expect(() => parseYmd("2026-02-30")).toThrow(/no existe/);
    expect(daysBetweenYmd("2026-11-20", "2026-11-24")).toBe(4);
    expect(shiftYmd("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("argumentos del CLI", () => {
  it("acepta --opcion valor y --opcion=valor; --date se valida", () => {
    const a = argvHelpers(["node", "main", "--date=2026-11-04", "--evidence", "https://a", "--evidence=https://b", "--auto"]);
    expect(a.arg("--date")).toBe("2026-11-04");
    expect(a.all("--evidence")).toEqual(["https://a", "https://b"]);
    expect(a.has("--auto")).toBe(true);
    expect(a.has("--date")).toBe(true);
    expect(dateArg(a)).toBe("2026-11-04");
    expect(() => dateArg(argvHelpers(["node", "main", "--date", "pronto"]))).toThrow(/--date inválida/);
    expect(dateArg(argvHelpers(["node", "main", "--date", "ayer"]), new Date("2026-11-05T15:00:00Z"))).toBe("2026-11-04");
  });
});

describe("errores sin datos sensibles", () => {
  it("quita líneas con cookies o autorización y enmascara credenciales sueltas", () => {
    const e = new Error("Fallo de red\ncookie: sb-auth-token=abc\nAuthorization: Basic Zm9vOmJhcg==\nusando Bearer abcdefghijklmnop");
    const text = safeErrorText(e);
    expect(text).not.toMatch(/sb-auth-token|Zm9vOmJhcg|abcdefghijklmnop/);
    expect(text).toContain("Bearer [REDACTADO]");
    expect(errorLine(e)).toBe("Fallo de red");
  });
});
