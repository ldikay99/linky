import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";
import { applyPreview } from "#lib/apply/apply";
import { createMockAzureClient, createHttpAzureClient } from "#lib/azure/client";
import { resolveAzureAccess } from "#lib/azure/access";
import { errorOutput } from "#lib/cli/output";
import { loadProfile } from "#lib/profile/store";
import type { ApplyPreview } from "#lib/types";

export default defineTool({
  description:
    "Aplica preview Azure SOLO tras aprobación humana + snapshotHash. Journal fail-closed. Credencial de `azure connect` de la organización principal (u org).",
  inputSchema: z.object({
    dataDir: z.string().optional(),
    org: z.string().optional(),
    approvedBy: z.string().min(1),
    approvedSnapshotHash: z.string().min(16),
    note: z.string().optional(),
    preview: z.object({
      generatedAt: z.string(),
      changes: z.array(z.record(z.string(), z.unknown())),
      humanSummary: z.array(z.string()),
      requiresExplicitApproval: z.literal(true),
      snapshotHash: z.string(),
    }),
  }),
  approval: always(),
  async execute(input) {
    const profile = await loadProfile(input.dataDir);
    if (!profile) return { error: "Sin perfil" };
    try {
      let client;
      if (process.env.LINKY_AZURE_MODE === "mock") client = createMockAzureClient().client;
      else {
        const access = await resolveAzureAccess({ org: input.org, dataDir: input.dataDir });
        client = createHttpAzureClient({ organizationUrl: access.organizationUrl, project: profile.azure.project, ...access.auth });
      }
      return await applyPreview(
        client,
        input.preview as unknown as ApplyPreview,
        { approved: true, approvedBy: input.approvedBy, approvedSnapshotHash: input.approvedSnapshotHash, note: input.note },
        { dataDir: input.dataDir, profile },
      );
    } catch (e) {
      return errorOutput(e);
    }
  },
});
