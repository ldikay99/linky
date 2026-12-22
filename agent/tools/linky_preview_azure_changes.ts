import { defineTool } from "eve/tools";
import { z } from "zod";
import { ensureProfile } from "#lib/profile/auto";
import { projectOf } from "#lib/profile/store";
import { buildDayPlan } from "#lib/planning/day";
import { previewDayChanges } from "#lib/apply/preview";
import { createMockAzureClient, createHttpAzureClient } from "#lib/azure/client";
import { resolveAzureAccess } from "#lib/azure/access";
import { errorOutput } from "#lib/cli/output";

export default defineTool({
  description:
    "Previsualiza cambios Azure (incl. adjuntos locales). No aplica. Credencial de `azure connect` de la organización principal (u org). Mock si LINKY_AZURE_MODE=mock.",
  inputSchema: z.object({
    dataDir: z.string().optional(),
    org: z.string().optional(),
    date: z.string().optional(),
    allowHuCreate: z.boolean().optional(),
    // Linky no cierra work items: el cierre lo hace el líder del equipo.
    intents: z.record(z.string(), z.enum(["entregado", "en_curso", "planeado"])).optional(),
    activities: z.array(
      z.object({
        id: z.string().optional(),
        kind: z.enum(["planned", "done"]),
        title: z.string(),
        shortDescription: z.string().optional(),
        workItemId: z.number().optional(),
        parentHuId: z.number().optional(),
        workItemType: z.string().optional(),
        minutesSpent: z.number().optional(),
        evidenceLinks: z.array(z.string()).optional(),
        evidenceImages: z.array(z.string()).optional(),
        meetingOrCallLinks: z.array(z.string()).optional(),
        expectedRev: z.number().optional(),
      }),
    ),
  }),
  async execute(input) {
    try {
      const profile = await ensureProfile(input.dataDir);
      const plan = buildDayPlan(profile, { date: input.date, activities: input.activities });
      let client;
      if (process.env.LINKY_AZURE_MODE === "mock") client = createMockAzureClient().client;
      else {
        const access = await resolveAzureAccess({ org: input.org, dataDir: input.dataDir });
        client = createHttpAzureClient({ organizationUrl: access.organizationUrl, project: projectOf(profile), ...access.auth });
      }
      return await previewDayChanges(profile, plan, client, { allowHuCreate: input.allowHuCreate, intents: input.intents });
    } catch (e) {
      return errorOutput(e);
    }
  },
});
