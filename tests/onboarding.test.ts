import { describe, expect, it } from "vitest";
import { access } from "node:fs/promises";
import { tempDir } from "./support/tempDir.js";
import path from "node:path";
import { createMockAzureClient } from "../agent/lib/azure/client.js";
import { runOnboarding } from "../agent/lib/onboarding/wizard.js";
import { loadProfile } from "../agent/lib/profile/store.js";
import { createFakeSecretStore } from "../agent/lib/security/secretStore.js";
import { secretsDir } from "../agent/lib/security/paths.js";
import type { OnboardingAnswers } from "../agent/lib/onboarding/wizard.js";
import { registerAzureOrg } from "../agent/lib/azure/orgs.js";
import { patReminderFor } from "../agent/lib/security/patLifecycle.js";

const baseAnswers: OnboardingAnswers = {
  organizationUrl: "https://dev.azure.com/ExampleOrg",
  project: "Example Project",
  pat: "synthetic-pat-not-real-0000",
  occupation: "Ingeniero de datos",
  projectContext: "Plataforma sintética de reportes y calidad de datos",
  assignedDisplayName: "Persona Demo",
  responsibleTag: "RESPONSABLE-DEMO",
  responsibleMention: "@responsable.demo",
  huCreation: "leader_or_third_party_only",
  huRefine: "leader_or_third_party_only",
  taskDelivery: "same_user",
  taskClose: "leader_or_third_party",
  huClose: "leader_or_third_party",
  lunchMinutes: 60,
  lunchStart: "12:00",
  lunchEnd: "13:00",
  confirmScheduleInterpretation: true,
  ambiguousScheduleText: "lunes a viernes 8:30–18 y viernes 8–17",
  patCreatedOn: "2026-10-01",
  patExpiresOn: "2027-06-01",
  deviceTimeZone: "America/Bogota",
  confirmDeviceTimeZone: true,
  scopeChoice: "work_items_rw",
};

describe("onboarding", () => {
  it("exige proyecto/ocupación/contexto/almuerzo/horario confirmado; sin PAT en perfil", async () => {
    const dataDir = await tempDir("linky-test-");
    const fake = createFakeSecretStore();
    const { client } = createMockAzureClient();
    const result = await runOnboarding(baseAnswers, {
      dataDir,
      createClient: () => client,
      secretStore: fake,
      nowMs: Date.parse("2026-11-05T15:00:00.000Z"),
    });
    const profile = await loadProfile(dataDir);
    expect(profile!.azure.project).toBe("Example Project");
    expect(profile!.workContext.occupation).toMatch(/Ingeniero/);
    expect(profile!.closeRequiresExplicitUserIntent).toBe(true);
    expect(profile!.schedule.scheduleInterpretationConfirmed).toBe(true);
    expect(profile!.schedule.lunchAsked).toBe(true);
    expect(profile!.responsibility.responsibleTag).toBe("RESPONSABLE-DEMO");
    expect(JSON.stringify(profile)).not.toContain("synthetic-pat-not-real-0000");
    expect(result.scheduleSummary).toMatch(/lun/);
    await expect(access(path.join(secretsDir(dataDir), "azure-pat"))).rejects.toBeTruthy();
  });

  it("no le pide el vencimiento del PAT a la persona: toma el de azure connect y, sin él, sigue sin fecha", async () => {
    const { patExpiresOn: _omit, ...answers } = baseAnswers;
    const deps = (dataDir: string) => ({ dataDir, createClient: () => createMockAzureClient().client, secretStore: createFakeSecretStore(), nowMs: Date.parse("2026-11-24T15:00:00.000Z") });

    const none = await tempDir("linky-test-");
    const withoutDate = await runOnboarding(answers, deps(none));
    expect(withoutDate.profile.patLifecycle?.expiresOn).toBeUndefined();
    expect(withoutDate.profile.patLifecycle?.notes?.[0]).toMatch(/detecta el token vencido cuando deja de funcionar/);
    expect(patReminderFor(withoutDate.profile.patLifecycle)).toBeNull();

    // azure connect / azure expires --from-mail registraron la fecha de esa organización.
    const registered = await tempDir("linky-test-");
    await registerAzureOrg({ organizationUrl: "https://dev.azure.com/OtraOrg", auth: "pat", expiresOn: "2027-01-10" }, { dataDir: registered });
    await registerAzureOrg({ organizationUrl: "https://dev.azure.com/exampleorg", auth: "pat", expiresOn: "2027-02-22" }, { primary: true, dataDir: registered });
    const fromConnect = await runOnboarding(answers, deps(registered));
    expect(fromConnect.profile.patLifecycle?.expiresOn).toBe("2027-02-22");
    expect(patReminderFor(fromConnect.profile.patLifecycle)?.expiresOn).toBe("2027-02-22");

    // Una fecha registrada ya pasada no sirve de recordatorio ni bloquea el onboarding.
    const past = await tempDir("linky-test-");
    await registerAzureOrg({ organizationUrl: "https://dev.azure.com/ExampleOrg", auth: "pat", expiresOn: "2026-11-01" }, { primary: true, dataDir: past });
    expect((await runOnboarding(answers, deps(past))).profile.patLifecycle?.expiresOn).toBeUndefined();

    // La que indica la persona tiene prioridad y se valida.
    expect((await runOnboarding({ ...answers, patExpiresOn: "2027-03-01" }, deps(registered))).profile.patLifecycle?.expiresOn).toBe("2027-03-01");
    await expect(runOnboarding({ ...answers, patExpiresOn: "2026-11-01" }, deps(none))).rejects.toThrow(/fecha futura/);
  });

  it("falla sin confirmScheduleInterpretation", async () => {
    const dataDir = await tempDir("linky-test-");
    const fake = createFakeSecretStore();
    const { client } = createMockAzureClient();
    await expect(
      runOnboarding(
        { ...baseAnswers, confirmScheduleInterpretation: false as unknown as true },
        { dataDir, createClient: () => client, secretStore: fake, nowMs: Date.parse("2026-11-05T15:00:00.000Z") },
      ),
    ).rejects.toThrow(/confirmScheduleInterpretation/);
  });

  it("rechaza organizationUrl arbitraria", async () => {
    const dataDir = await tempDir("linky-test-");
    const fake = createFakeSecretStore();
    const { client } = createMockAzureClient();
    await expect(
      runOnboarding(
        { ...baseAnswers, organizationUrl: "https://evil.example/steal" },
        { dataDir, createClient: () => client, secretStore: fake, nowMs: Date.parse("2026-11-05T15:00:00.000Z") },
      ),
    ).rejects.toThrow(/no permitida|HTTPS|dev\.azure/i);
  });
});

describe("onboarding sin esperar a Azure", () => {
  const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  const offline = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });

  it("si Azure no contesta a tiempo, el perfil se guarda igual y los campos se leen cuando hagan falta", async () => {
    const dataDir = await tempDir("linky-test-");
    const { client } = createMockAzureClient();
    const silent = { ...client, probePermissions: () => Promise.reject(timeout()), getProcessMeta: () => Promise.reject(offline()) };
    const result = await runOnboarding(baseAnswers, { dataDir, createClient: () => silent, secretStore: createFakeSecretStore(), nowMs: Date.parse("2026-11-05T15:00:00.000Z") });
    const profile = (await loadProfile(dataDir))!;
    expect(profile.azure.project).toBe("Example Project");
    expect(profile.processCache).toEqual({});
    expect(result.permissionNotes.join(" ")).toMatch(/no respondió a tiempo/);
    expect(result.fieldNotes.join(" ")).toMatch(/fetch failed/);
  });

  it("una negativa de Azure (proyecto o token) sí detiene el guardado", async () => {
    const dataDir = await tempDir("linky-test-");
    const { client } = createMockAzureClient();
    const denied = { ...client, probePermissions: async () => ({ canRead: false, canCreateWorkItems: false, canUpdateWorkItems: false, canChangeState: false, notes: ["No se pudo leer tipos (HTTP 404)."] }) };
    await expect(runOnboarding(baseAnswers, { dataDir, createClient: () => denied, secretStore: createFakeSecretStore(), nowMs: Date.parse("2026-11-05T15:00:00.000Z") })).rejects.toThrow(/Sin acceso de lectura/);
    const expired = { ...client, probePermissions: () => Promise.reject(Object.assign(new Error("Azure redirigió al inicio de sesión"), { name: "AzureSessionExpiredError" })) };
    await expect(runOnboarding(baseAnswers, { dataDir, createClient: () => expired, secretStore: createFakeSecretStore(), nowMs: Date.parse("2026-11-05T15:00:00.000Z") })).rejects.toThrow(/inicio de sesión/);
    expect(await loadProfile(dataDir)).toBeNull();
  });
});
