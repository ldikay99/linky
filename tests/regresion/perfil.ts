/** Perfil de Linky de la persona de las pruebas, como si ya lo hubiera corregido a mano (el PAT está en su bóveda). */
import { createEmptyProfile, defaultSchedule, saveProfile } from "../../agent/lib/profile/store.js";
import { ME, ORG, PROJECT } from "../../web/tests/e2e/fakes.js";

export async function guardarPerfil(linkyDir: string): Promise<void> {
  await saveProfile(
    createEmptyProfile({
      azure: { organizationUrl: ORG, project: PROJECT, defaultTags: [] },
      workContext: { occupation: "Analista de datos", projectContext: "Tablero de solicitudes por canal" },
      responsibility: { assignedDisplayName: ME.displayName, responsibleTag: "RESPONSABLE-DEMO", responsibleMention: "@responsable.demo" },
      huCreation: "leader_or_third_party_only",
      schedule: { ...defaultSchedule(), lunchStart: "12:00", lunchEnd: "13:00" },
    }),
    linkyDir,
  );
}
