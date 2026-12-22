/**
 * Credencial de Azure para una organización, la misma para el CLI, el MCP, la web y el adaptador eve.
 * Organización: la pedida (dirección, nombre o etiqueta, ver resolveOrgInput) > la principal registrada > la del perfil > la de la sesión web anterior a las organizaciones.
 * Credencial: PAT de esa organización (`azure connect`) → PAT global → sesión web de esa organización.
 */
import { LinkyError } from "../cli/output.js";
import { loadProfile } from "../profile/store.js";
import { resolveRiporSecretStore } from "../ripor/http/session.js";
import { validateOrganizationUrl } from "../security/orgUrl.js";
import { readAzurePat } from "../security/secrets.js";
import type { AzureCredentials } from "./http.js";
import { loadAzureOrgs, readOrgPat, resolveOrgInput } from "./orgs.js";
import { azureCookieHeader, loadAzureWebSession } from "./webSession.js";

export type AzureAccess = { organizationUrl: string; auth: AzureCredentials; method: "pat" | "web" };

export async function resolveAzureAccess(opts: { org?: string; dataDir?: string }): Promise<AzureAccess> {
  const store = await resolveRiporSecretStore();
  const reg = await loadAzureOrgs(opts.dataDir);
  const profile = await loadProfile(opts.dataDir);
  const legacyWeb = opts.org || reg.primary || profile ? null : await loadAzureWebSession(store);
  const raw = (opts.org ? resolveOrgInput(opts.org, reg) : undefined) ?? reg.primary ?? profile?.azure.organizationUrl ?? legacyWeb?.organizationUrl;
  if (!raw) throw new LinkyError("Falta organización Azure: azure connect --org https://dev.azure.com/<org> --primary (o azure login).", "npm run linky -- azure connect --org https://dev.azure.com/<org> --primary");
  const organizationUrl = validateOrganizationUrl(raw).organizationUrl;

  const orgPat = await readOrgPat(store, organizationUrl);
  if (orgPat) return { organizationUrl, auth: { pat: orgPat }, method: "pat" };
  const web = await loadAzureWebSession(store, organizationUrl);
  const globalPat = await readAzurePat({ dataDir: opts.dataDir });
  // El PAT global solo se usa si la org no tiene credencial propia (un PAT suele valer para una sola org).
  if (globalPat && !web) return { organizationUrl, auth: { pat: globalPat }, method: "pat" };
  if (web) return { organizationUrl, auth: { cookie: azureCookieHeader({ ...web, organizationUrl }) }, method: "web" };
  const others = reg.orgs.map((o) => validateOrganizationUrl(o.organizationUrl).organization);
  throw new LinkyError(`Sin acceso a ${organizationUrl}: azure connect --org ${organizationUrl} (PAT) o azure login --org ${organizationUrl}.${others.length ? ` Conectadas: ${others.join(", ")}.` : ""}`, `npm run linky -- azure connect --org ${organizationUrl}`);
}
