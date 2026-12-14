/**
 * Repositorios de Azure Repos leídos con el mismo token de Azure de la persona: sin carpetas locales ni git instalado,
 * así funciona igual en su equipo, en un servidor o en Docker. Los commits salen de lo que la persona subió (pushes):
 * cubren todas las ramas, no solo la principal.
 */
import { createAzureReader, type AzureCredentials } from "../azure/http.js";
import { zonedToUtc } from "../calendar/ics.js";
import { DAY_MS } from "../planning/dates.js";
import { workItemRefs, type Commit } from "./git.js";

/** Repo de Azure vinculado como evidencia. `org` es la URL de la organización. */
export type AzureRepoRef = { org: string; project: string; id: string; name: string; webUrl: string };

type Access = { organizationUrl: string; auth: AzureCredentials; fetchImpl?: typeof fetch };
type RepoApi = { id: string; name: string; webUrl?: string; isDisabled?: boolean; project: { name: string } };

/** Consultas simultáneas por organización: con más, Azure empieza a rechazar. */
const PARALLEL = 6;

async function mapLimited<T, R>(items: T[], fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  return out;
}

const repoPath = (r: { project: string; id: string }) => `/${encodeURIComponent(r.project)}/_apis/git/repositories/${r.id}`;

/** Todos los repos activos de la organización que el token puede ver. */
export async function listAzureRepos(input: Access): Promise<AzureRepoRef[]> {
  const az = createAzureReader(input);
  const r = await az.get<{ value: RepoApi[] }>("/_apis/git/repositories?api-version=7.1");
  return r.value
    .filter((x) => !x.isDisabled)
    .map((x) => ({
      org: az.organizationUrl,
      project: x.project.name,
      id: x.id,
      name: x.name,
      webUrl: x.webUrl ?? `${az.organizationUrl}/${encodeURIComponent(x.project.name)}/_git/${encodeURIComponent(x.name)}`,
    }))
    .sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name));
}

/** Repos de la organización donde la persona subió cambios en los últimos `days` días. */
export async function findMyAzureRepos(input: Access & { days: number }): Promise<{ all: AzureRepoRef[]; mine: AzureRepoRef[] }> {
  const az = createAzureReader(input);
  const me = (await az.connectionData()).authenticatedUser.id;
  const all = await listAzureRepos(input);
  const from = new Date(Date.now() - input.days * DAY_MS).toISOString();
  const hits = await mapLimited(all, async (r) => {
    try {
      const p = await az.get<{ value: unknown[] }>(`${repoPath(r)}/pushes?searchCriteria.pusherId=${me}&searchCriteria.fromDate=${from}&$top=1&api-version=7.1`, 2);
      return p.value.length > 0;
    } catch {
      return false; // repo sin permiso de lectura de código: no es de la persona
    }
  });
  return { all, mine: all.filter((_, i) => hits[i]) };
}

type PushCommit = { commitId: string; comment?: string; author?: { email?: string; date?: string } };

const MERGE_RE = /^Merge (branch|pull request|remote-tracking|commit)\b/i;

/**
 * Commits del día de la persona en sus repos de Azure: los que escribió ese día o subió ese día, de cualquier rama.
 * Sin merges automáticos ni commits ajenos.
 */
export async function azureCommitsOn(input: Access & { repos: AzureRepoRef[]; dateYmd: string; timeZone: string; authorEmails?: string[] }): Promise<Commit[]> {
  if (!input.repos.length) return [];
  const az = createAzureReader(input);
  const user = (await az.connectionData()).authenticatedUser;
  const emails = new Set([user.properties?.Account?.$value, ...(input.authorEmails ?? [])].filter((e): e is string => Boolean(e)).map((e) => e.toLowerCase()));
  const [y, m, d] = input.dateYmd.split("-").map(Number);
  const start = zonedToUtc(y, m, d, 0, 0, 0, input.timeZone);
  const end = start + DAY_MS;
  // Lo escrito ese día puede subirse después: se miran 3 días de pushes y se filtra por fecha del commit o del push.
  const until = end + 2 * DAY_MS;
  const inDay = (iso?: string) => Boolean(iso) && Date.parse(iso!) >= start && Date.parse(iso!) < end;
  const perRepo = await mapLimited(input.repos, async (r) => {
    const pushes = await az.get<{ value: Array<{ pushId: number; date: string }> }>(
      `${repoPath(r)}/pushes?searchCriteria.pusherId=${user.id}&searchCriteria.fromDate=${new Date(start).toISOString()}&searchCriteria.toDate=${new Date(until).toISOString()}&$top=100&api-version=7.1`,
    );
    const out: Commit[] = [];
    for (const p of pushes.value) {
      const detail = await az.get<{ commits?: PushCommit[] }>(`${repoPath(r)}/pushes/${p.pushId}?api-version=7.1`);
      for (const c of detail.commits ?? []) {
        const message = (c.comment ?? "").split("\n")[0].trim();
        if (MERGE_RE.test(message)) continue;
        if (emails.size && c.author?.email && !emails.has(c.author.email.toLowerCase())) continue;
        if (!inDay(c.author?.date) && !inDay(p.date)) continue;
        out.push({
          repo: r.name,
          sha: c.commitId,
          short: c.commitId.slice(0, 7),
          time: c.author?.date ?? p.date,
          message,
          url: `${r.webUrl}/commit/${c.commitId}`,
          workItems: workItemRefs(message, true),
        });
      }
    }
    return out;
  });
  const seen = new Set<string>();
  return perRepo
    .flat()
    .filter((c) => (seen.has(c.sha) ? false : (seen.add(c.sha), true)))
    .sort((a, b) => a.time.localeCompare(b.time));
}
