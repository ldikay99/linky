/**
 * Perfil de Linky de la persona de las pruebas (lo piden los comandos que reconcilian). El PAT real ya está en su
 * bóveda por `azure connect`; aquí solo se guarda el perfil, con un almacén de secretos descartable.
 */
import { createMockAzureClient } from "../../agent/lib/azure/client.js";
import { runOnboarding } from "../../agent/lib/onboarding/wizard.js";
import { createFakeSecretStore } from "../../agent/lib/security/secretStore.js";
import { ME, ORG, PROJECT } from "../../web/tests/e2e/fakes.js";

export async function guardarPerfil(linkyDir: string): Promise<void> {
  const hoy = Date.now();
  const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  await runOnboarding(
    {
      organizationUrl: ORG,
      project: PROJECT,
      pat: "sintetico-no-real",
      occupation: "Analista de datos",
      projectContext: "Tablero de solicitudes por canal",
      assignedDisplayName: ME.displayName,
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
      patCreatedOn: ymd(hoy - 86_400_000),
      patExpiresOn: ymd(hoy + 89 * 86_400_000),
      deviceTimeZone: "America/Bogota",
      confirmDeviceTimeZone: true,
      scopeChoice: "work_items_rw",
    },
    { dataDir: linkyDir, createClient: () => createMockAzureClient().client, secretStore: createFakeSecretStore(), nowMs: hoy },
  );
}
