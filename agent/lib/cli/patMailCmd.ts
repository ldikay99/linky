/**
 * Vencimiento de PATs leído de los correos de Azure DevOps (sin preguntar a la persona).
 */
import { loadAzureOrgs, orgKey, registerAzureOrg } from "../azure/orgs.js";
import { parsePatMail, patExpiriesByOrg, type PatMail } from "../azure/patMail.js";
import { mailSearch, mailWarnings } from "../mail/accounts.js";

type PatExpiries = ReturnType<typeof patExpiriesByOrg>;

/**
 * Una organización con correos en la cuenta principal se lee solo de ahí: la otra cuenta puede tener su propio token en la misma, con
 * otra fecha. De las adicionales sale lo de las organizaciones que la principal no tiene.
 */
export function mergePatExpiries(principal: PatMail[], adicionales: PatMail[]): PatExpiries {
  const propias = new Set(principal.map((m) => m.organization.toLowerCase()));
  return patExpiriesByOrg([...principal, ...adicionales.filter((m) => !propias.has(m.organization.toLowerCase()))]);
}

export async function readPatExpiries(dataDir?: string, opts?: { days?: number; max?: number }): Promise<PatExpiries & { avisos: string[] }> {
  const { principal, adicionales, fallas } = await mailSearch({
    query: `from:azuredevops@microsoft.com "personal access token" newer_than:${opts?.days ?? 200}d`,
    max: opts?.max ?? 15,
    dataDir,
  });
  const pats = (messages: typeof principal) => messages.map((m) => parsePatMail(m.subject, m.body, m.received)).filter((m): m is PatMail => Boolean(m));
  return { ...mergePatExpiries(pats(principal), pats(adicionales)), avisos: mailWarnings(fallas) };
}

/** Registra el vencimiento (token más reciente por organización) en las organizaciones conectadas. */
export async function applyPatExpiriesFromMail(dataDir?: string, onlyOrg?: string, opts?: { days?: number; max?: number }) {
  const { latestAdded, nearing, avisos } = await readPatExpiries(dataDir, opts);
  const reg = await loadAzureOrgs(dataDir);
  const updated: Array<{ organizacion: string; vence: string; fuente: string }> = [];
  for (const o of reg.orgs) {
    if (onlyOrg && orgKey(o.organizationUrl) !== orgKey(onlyOrg)) continue;
    const mail = latestAdded.get(orgKey(o.organizationUrl));
    if (!mail || mail.expiresOn === o.expiresOn) continue;
    await registerAzureOrg({ ...o, expiresOn: mail.expiresOn }, { primary: reg.primary === o.organizationUrl, dataDir });
    updated.push({ organizacion: o.organizationUrl, vence: mail.expiresOn, fuente: `correo de Azure del ${mail.receivedOn ?? "?"}` });
  }
  const sinCorreo = reg.orgs.filter((o) => !latestAdded.has(orgKey(o.organizationUrl))).map((o) => o.organizationUrl);
  return { actualizados: updated, sinCorreo, avisosDeAzure: nearing, ...(avisos.length ? { avisos } : {}) };
}
