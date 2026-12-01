import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { MSG } from "../shared/messages.js";
import { PASSWORD_MAX, PASSWORD_MIN, formatCount } from "../shared/limits.js";
import { canManagePeople, canScanRepos, isAdmin } from "../shared/roles.js";
import { LIMITS, Schemas, fieldErrors } from "../shared/schemas.js";
import { aiErrorMessage } from "../server/chat/engine.js";
import { createFiles } from "../server/files/files.js";
import { cliError } from "../server/linky/cliError.js";
import { onboardingAnswers } from "../server/linky/connectors.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";

describe("reglas compartidas (misma validación en interfaz y servidor)", () => {
  it("mensaje vacío, demasiado largo o con demasiados adjuntos", () => {
    const empty = Schemas.chat.safeParse({ kind: "message", text: "   ", attachmentIds: [] });
    expect(empty.success).toBe(false);
    expect(empty.error?.issues[0].message).toBe(MSG.emptyMessage);
    const long = Schemas.chat.safeParse({ kind: "message", text: "x".repeat(LIMITS.messageChars + 1) });
    expect(long.error?.issues[0].message).toBe(MSG.messageTooLong);
    const ids = Array.from({ length: LIMITS.attachments + 1 }, () => crypto.randomUUID());
    expect(Schemas.chat.safeParse({ kind: "message", text: "hola", attachmentIds: ids }).error?.issues[0].message).toBe(MSG.tooManyAttachments);
  });
  it("conector de Azure con mensajes por campo", () => {
    const r = Schemas.azureConnect.safeParse({ organizationUrl: "http://otra.com", pat: "corto" });
    expect(fieldErrors(r.error!)).toEqual({ organizationUrl: MSG.orgUrl, pat: MSG.pat });
  });
  it("horario: la salida va después de la entrada", () => {
    const base = {
      organizationUrl: "https://dev.azure.com/Org",
      project: "P",
      occupation: "Analista",
      projectContext: "Contexto",
      assignedDisplayName: "Persona",
      mondayToThursday: { start: "18:00", end: "08:30" },
      friday: { start: "08:00", end: "17:00" },
      lunchStart: "12:00",
      lunchEnd: "13:00",
      huCreation: "scrum_or_third_party_only",
      taskClose: "scrum_or_third_party",
      huClose: "scrum_or_third_party",
    };
    expect(fieldErrors(Schemas.profile.safeParse(base).error!)["mondayToThursday.end"]).toBe(MSG.range);
    const ok = Schemas.profile.safeParse({ ...base, mondayToThursday: { start: "08:30", end: "18:00" } });
    expect(ok.success).toBe(true);
    // El vencimiento del PAT no se pregunta ni se inventa: el onboarding toma el que registró azure connect.
    const answers = onboardingAnswers(ok.data!);
    expect(answers).not.toHaveProperty("patExpiresOn");
    expect(answers).toMatchObject({ scopeChoice: "full_access", lunchMinutes: 60 });
  });
  it("los mensajes citan los mismos límites que validan los esquemas", () => {
    expect(MSG.messageTooLong).toContain(formatCount(LIMITS.messageChars));
    expect(MSG.tooManyAttachments).toContain(String(LIMITS.attachments));
    expect(MSG.titleTooLong).toContain(String(LIMITS.titleChars));
    expect(MSG.memoryTooLong).toContain(formatCount(LIMITS.memoryChars));
    expect(MSG.passwordShort).toContain(String(PASSWORD_MIN));
    expect(MSG.passwordLong).toContain(String(PASSWORD_MAX));
    expect(Schemas.login.safeParse({ email: "a@b.co", password: "x".repeat(LIMITS.passwordInputChars + 1) }).error?.issues[0].message).toBe(MSG.passwordLong);
    expect(Schemas.newUser.safeParse({ name: "x".repeat(LIMITS.nameChars + 1), email: "a@b.co", role: "member" }).error?.issues[0].message).toBe(MSG.tooLong(LIMITS.nameChars));
  });
  it("roles: lo que la interfaz muestra es lo que el servidor permite", () => {
    expect([isAdmin({ role: "owner" }), isAdmin({ role: "admin" }), isAdmin({ role: "member" })]).toEqual([true, true, false]);
    expect(canManagePeople({ role: "admin" }, "multi")).toBe(true);
    expect(canManagePeople({ role: "member" }, "multi")).toBe(false);
    expect(canManagePeople({ role: "owner" }, "single")).toBe(false);
    expect([canScanRepos("single"), canScanRepos("multi")]).toEqual([true, false]);
  });
  it("título de conversación", () => {
    expect(Schemas.rename.safeParse({ title: "  " }).error?.issues[0].message).toBe(MSG.titleEmpty);
    expect(Schemas.rename.safeParse({ title: "x".repeat(121) }).error?.issues[0].message).toBe(MSG.titleTooLong);
  });
});

describe("mensajes de error seguros", () => {
  it("los errores del CLI salen cortos, sin rutas internas ni comandos", () => {
    expect(cliError("Error: No existe C:\\Users\\Persona\\.linky\\profile.json")).not.toMatch(/Users|profile\.json/);
    expect(cliError('{"error":"Falta PAT: ejecuta primero npm run linky -- azure connect --org <url>."}')).toBe("Falta PAT");
    expect(cliError("Tiempo agotado; el proceso se cerró")).toBe(MSG.timeout);
    expect(cliError("")).toBe(MSG.internal);
    expect(cliError("x".repeat(500)).length).toBeLessThanOrEqual(160);
  });
  it("errores del proveedor de IA sin detalles", () => {
    expect(aiErrorMessage({ statusCode: 401, message: "Invalid API key sk-..." })).toBe(MSG.aiAuth);
    expect(aiErrorMessage({ statusCode: 429 })).toBe(MSG.aiRate);
    expect(aiErrorMessage(new Error("socket hang up at https://api..."))).toBe(MSG.aiFailed);
  });
});

describe("borrar los datos de una persona", () => {
  it("borra conversaciones y adjuntos cifrados solo de esa persona", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "linky-del-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const keys = new KeyRing(randomBytes(32));
    const store = await openStore(dir, keys);
    onTestFinished(() => store.close());
    const files = createFiles(dir, keys, store);
    const a = await store.createUser("A", null, "member");
    const b = await store.createUser("B", null, "member");
    await store.createConversation(a.id, "uno");
    await store.createConversation(a.id, "dos");
    await store.createConversation(b.id, "de B");
    const f = await files.save(a.id, "nota.txt", Buffer.from("hola"));
    expect(await store.deleteUserData(a.id)).toEqual({ conversations: 2, memories: 0, files: 1 });
    await files.removeAll(a.id);
    expect(await store.listConversations(a.id)).toEqual([]);
    expect(await files.read(a.id, f.id)).toBeNull();
    expect((await store.listConversations(b.id)).map((c) => c.title)).toEqual(["de B"]);
    expect(await store.renameConversation(a.id, crypto.randomUUID(), "x")).toBe(false);
  });
});
