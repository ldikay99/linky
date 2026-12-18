/**
 * Varias organizaciones Azure DevOps por persona (p. ej. la de su empresa + la de un cliente/consorcio).
 * Registro SIN secretos en ~/.linky/azure-orgs.json; credenciales por organización en keyring:
 *   PAT       → service "linky-azure-devops", account "pat:<org>"  (fallback: account "pat" global)
 *   Sesión web → service "linky-azure-web:<org>"
 * La organización PRINCIPAL es el default; otra solo si el usuario la pide.
 */
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { validateOrganizationUrl } from "../security/orgUrl.js";
import { LINKY_SECRET_ACCOUNT, LINKY_SECRET_SERVICE } from "../security/secrets.js";
import type { SecretStore } from "../security/secretStore.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";

export type AzureOrgEntry = {
  organizationUrl: string;
  auth: "pat" | "web";
  label?: string;
  /** Vencimiento del PAT informado por la persona (YYYY-MM-DD), para avisar antes. */
  expiresOn?: string;
};
export type AzureOrgRegistry = { primary?: string; orgs: AzureOrgEntry[] };

const registryPath = (dataDir?: string) => path.join(linkyDataDir(dataDir), "azure-orgs.json");

export function orgKey(organizationUrl: string): string {
  return validateOrganizationUrl(organizationUrl).organization.toLowerCase();
}

export function loadAzureOrgs(dataDir?: string): Promise<AzureOrgRegistry> {
  return readJsonFileOr<AzureOrgRegistry>(registryPath(dataDir), { orgs: [] });
}

const ORG_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

/**
 * La organización como la nombre quien llama (la persona o el asistente): su dirección, la dirección de algo dentro de ella
 * (un proyecto, un repo), «dev.azure.com/org», «org.visualstudio.com», su nombre o su etiqueta. Devuelve la dirección de la
 * organización; lo que no se reconoce vuelve tal cual, para que la validación diga qué formato se espera.
 */
export function resolveOrgInput(raw: string, reg: AzureOrgRegistry): string {
  const t = raw.trim();
  if (!t) return raw;
  const withScheme = /^[a-z]+:\/\//i.test(t) ? t : /^(dev\.azure\.com\/|[a-z0-9-]+\.visualstudio\.com)/i.test(t) ? `https://${t}` : null;
  if (withScheme) {
    try {
      const u = new URL(withScheme);
      const host = u.hostname.toLowerCase();
      if (u.protocol === "https:" && !u.username && !u.password && host === "dev.azure.com") {
        const org = decodeURIComponent(u.pathname.split("/").filter(Boolean)[0] ?? "");
        if (ORG_NAME.test(org)) return known(reg, org) ?? `https://dev.azure.com/${org}`;
      }
      if (u.protocol === "https:" && !u.username && !u.password && /^[a-z0-9-]+\.visualstudio\.com$/.test(host)) return known(reg, host.split(".")[0]) ?? `https://${host}`;
    } catch {
      /* no es una dirección */
    }
    return raw;
  }
  const byLabel = reg.orgs.find((o) => o.label && o.label.trim().toLowerCase() === t.toLowerCase());
  if (byLabel) return byLabel.organizationUrl;
  if (ORG_NAME.test(t)) return known(reg, t) ?? `https://dev.azure.com/${t}`;
  return raw;
}

/** La dirección registrada de esa organización (con su forma: dev.azure.com o visualstudio.com). */
function known(reg: AzureOrgRegistry, name: string): string | undefined {
  return reg.orgs.find((o) => orgKey(o.organizationUrl) === name.toLowerCase())?.organizationUrl;
}

/** `--org` del CLI ya resuelto (ver resolveOrgInput): todos los comandos reciben la dirección de la organización. */
export async function normalizeOrgArgv(argv: string[], dataDir?: string): Promise<void> {
  const at = argv.findIndex((t) => t === "--org" || t.startsWith("--org="));
  if (at < 0) return;
  const inline = argv[at].startsWith("--org=");
  const value = inline ? argv[at].slice("--org=".length) : argv[at + 1];
  if (!value || value.startsWith("--")) return;
  const resolved = resolveOrgInput(value, await loadAzureOrgs(dataDir));
  if (resolved === value) return;
  if (inline) argv[at] = `--org=${resolved}`;
  else argv[at + 1] = resolved;
}

export async function registerAzureOrg(
  entry: AzureOrgEntry,
  opts: { primary?: boolean; dataDir?: string; /** Con un token nuevo, el vencimiento del anterior ya no vale. */ newToken?: boolean },
): Promise<AzureOrgRegistry> {
  const organizationUrl = validateOrganizationUrl(entry.organizationUrl).organizationUrl;
  const reg = await loadAzureOrgs(opts.dataDir);
  const others = reg.orgs.filter((o) => orgKey(o.organizationUrl) !== orgKey(organizationUrl));
  const prev = reg.orgs.find((o) => orgKey(o.organizationUrl) === orgKey(organizationUrl));
  const next: AzureOrgRegistry = {
    primary: opts.primary || !reg.primary ? organizationUrl : reg.primary,
    // Conservar el vencimiento ya informado si esta vez no se indicó (salvo que el token sea otro).
    orgs: [...others, { ...entry, organizationUrl, label: entry.label ?? prev?.label, expiresOn: entry.expiresOn ?? (opts.newToken ? undefined : prev?.expiresOn) }],
  };
  await writePrivateJson(registryPath(opts.dataDir), next);
  return next;
}

/** Quita una organización del registro; si era la principal, pasa a serlo la siguiente (o ninguna). */
export async function unregisterAzureOrg(organizationUrl: string, dataDir?: string): Promise<AzureOrgRegistry> {
  const key = orgKey(organizationUrl);
  const reg = await loadAzureOrgs(dataDir);
  const orgs = reg.orgs.filter((o) => orgKey(o.organizationUrl) !== key);
  const wasPrimary = reg.primary !== undefined && orgKey(reg.primary) === key;
  const next: AzureOrgRegistry = { primary: wasPrimary ? orgs[0]?.organizationUrl : reg.primary, orgs };
  await writePrivateJson(registryPath(dataDir), next);
  return next;
}

export async function setPrimaryAzureOrg(organizationUrl: string, dataDir?: string): Promise<AzureOrgRegistry> {
  const reg = await loadAzureOrgs(dataDir);
  const found = reg.orgs.find((o) => orgKey(o.organizationUrl) === orgKey(organizationUrl));
  if (!found) throw new Error(`Organización no registrada: ${organizationUrl}. Conéctala primero (azure connect / azure login).`);
  return registerAzureOrg(found, { primary: true, dataDir });
}

const orgPatAccount = (organizationUrl: string) => `${LINKY_SECRET_ACCOUNT}:${orgKey(organizationUrl)}`;

export async function saveOrgPat(store: SecretStore, organizationUrl: string, pat: string): Promise<void> {
  await store.set(LINKY_SECRET_SERVICE, orgPatAccount(organizationUrl), pat.trim());
}

/** PAT propio de la organización (el PAT global lo resuelve `resolveAzureAccess`). */
export async function readOrgPat(store: SecretStore, organizationUrl: string): Promise<string | null> {
  return (await store.get(LINKY_SECRET_SERVICE, orgPatAccount(organizationUrl))) ?? null;
}

export async function deleteOrgPat(store: SecretStore, organizationUrl: string): Promise<void> {
  await store.delete?.(LINKY_SECRET_SERVICE, orgPatAccount(organizationUrl));
}

export function webSessionService(organizationUrl: string): string {
  return `linky-azure-web:${orgKey(organizationUrl)}`;
}
