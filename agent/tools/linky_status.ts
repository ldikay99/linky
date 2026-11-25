import { defineTool } from "eve/tools";
import { z } from "zod";
import { resolveAzureAccess } from "#lib/azure/access";
import { loadProfile, profileExistsSummary } from "#lib/profile/store";
import { patStatusLabel } from "#lib/security/secrets";
import { linkyDataDir } from "#lib/security/paths";

export default defineTool({
  description: "Muestra si Linky está configurado (sin revelar secretos ni fragmentos de PAT).",
  inputSchema: z.object({ dataDir: z.string().optional(), org: z.string().optional() }),
  async execute({ dataDir, org }) {
    const profile = await loadProfile(dataDir);
    if (!profile) return { configured: false, dataDir: linkyDataDir(dataDir) };
    // La misma credencial que usan preview y apply: el PAT de `azure connect` de la organización principal (u org).
    const access = await resolveAzureAccess({ org, dataDir }).catch(() => null);
    return {
      configured: true,
      dataDir: linkyDataDir(dataDir),
      summary: profileExistsSummary(profile),
      organizationUrl: access?.organizationUrl ?? null,
      pat: patStatusLabel(access?.method === "pat"),
      secretBackend: profile.secretBackend ?? null,
      schedulingEnabled: profile.messaging.schedulingEnabled,
      aiNote:
        process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN
          ? "IA/Gateway parece configurada por entorno"
          : "Núcleo determinista usable sin IA pagada; Gateway no detectada",
    };
  },
});
