/**
 * Evidencia de desarrollo (opcional): commits y PRs de Azure del día.
 * Solo para quien desarrolla. Los repos se buscan en Azure con el mismo token (`dev azure`): sin carpetas locales,
 * funciona igual en el equipo de la persona, en un servidor o en Docker. `dev scan` (carpetas locales) queda para
 * quien usa el CLI en su equipo con repos fuera de Azure.
 */
import { execFileSync } from "node:child_process";
import { loadAzureOrgs } from "../azure/orgs.js";
import { azureCommitsOn, findMyAzureRepos, listAzureRepos, type AzureRepoRef } from "../dev/azureRepos.js";
import { commitsOn, defaultAuthorEmails, findRepos, hasRecentCommits, loadDevConfig, saveDevConfig, webBaseFromRemote, type Commit, type DevConfig } from "../dev/git.js";
import { azureProjectsFromBases, azurePullRequestsOn, type PullRequestItem } from "../dev/prs.js";
import { boardRefs, githubDayFor, loadGitHubAccounts, readGitHubToken } from "../dev/github.js";
import { resolveRiporSecretStore } from "../ripor/http/session.js";
import { errorLine } from "../security/redact.js";
import { validateOrganizationUrl } from "../security/orgUrl.js";
import { resolveAzureAccess } from "./azureCmd.js";
import { dateArg, type Argv } from "./args.js";
import { printJson, printUsage } from "./output.js";
import { workTimeZone } from "../planning/schedule.js";

function remoteBase(repo: string): string | undefined {
  try {
    const r = execFileSync("git", ["remote", "get-url", "origin"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    return webBaseFromRemote(r);
  } catch {
    return undefined;
  }
}

const sameOrg = (a: string, b: string) => validateOrganizationUrl(a).organization.toLowerCase() === validateOrganizationUrl(b).organization.toLowerCase();
const orgName = (url: string) => validateOrganizationUrl(url).organization;
const emptyConfig = (): DevConfig => ({ version: 1, repos: [], authorEmails: [] });

/** Organizaciones conectadas (o solo la pedida con --org). */
async function targetOrgs(a: Argv, dataDir?: string): Promise<string[]> {
  const reg = await loadAzureOrgs(dataDir);
  const want = a.arg("--org");
  const orgs = reg.orgs.map((o) => o.organizationUrl).filter((u) => !want || sameOrg(u, want));
  if (!orgs.length) throw new Error(want ? `La organización ${want} no está conectada.` : "Sin organizaciones de Azure conectadas: conecta Azure primero.");
  return orgs;
}

/**
 * Commits + PRs del día de Azure Repos, de GitHub y de carpetas locales (lo usan `dev day`, `linky day` y la propuesta de horas).
 * `known`: Tasks y HU del día, para relacionar commits que nombran su número sin AB#. undefined si la persona no activó nada.
 */
export async function devDay(dateYmd: string, dataDir?: string, opts: { known?: number[]; fetchImpl?: typeof fetch } = {}): Promise<{ commits: Commit[]; prs: PullRequestItem[]; errores: string[]; avisos?: string[] } | undefined> {
  const cfg = (await loadDevConfig(dataDir)) ?? emptyConfig();
  const azureRepos = cfg.azure ?? [];
  const accounts = await loadGitHubAccounts(dataDir);
  if (!cfg.repos.length && !azureRepos.length && !accounts.length) return undefined;
  const tz = workTimeZone();
  const errores: string[] = [];
  const avisos: string[] = [];
  const commits: Commit[] = cfg.repos.length ? commitsOn({ repos: cfg.repos, authorEmails: cfg.authorEmails, dateYmd, timeZone: tz }).map((c) => ({ ...c, source: "local" as const })) : [];
  const bases = [...cfg.repos.map(remoteBase).filter((b): b is string => Boolean(b)), ...azureRepos.map((r) => r.webUrl)];
  const prs: PullRequestItem[] = [];
  const reg = await loadAzureOrgs(dataDir);
  await Promise.all(
    reg.orgs.map(async (o) => {
      const mine = azureRepos.filter((r) => sameOrg(r.org, o.organizationUrl));
      const projects = azureProjectsFromBases(bases, o.organizationUrl);
      if (!projects.length && !mine.length) return;
      try {
        const access = await resolveAzureAccess({ org: o.organizationUrl, dataDir });
        const [found, opened] = await Promise.all([
          mine.length ? azureCommitsOn({ ...access, repos: mine, dateYmd, timeZone: tz, authorEmails: cfg.authorEmails }) : [],
          projects.length ? azurePullRequestsOn({ organizationUrl: access.organizationUrl, auth: access.auth, projects, dateYmd, timeZone: tz }) : [],
        ]);
        commits.push(...found.map((c) => ({ ...c, source: "azure" as const })));
        prs.push(...opened.map((p) => ({ ...p, source: "azure" as const })));
      } catch (e) {
        errores.push(`${o.organizationUrl}: ${errorLine(e)}`);
      }
    }),
  );
  // GitHub: cada cuenta con su token, en cualquier repo donde la persona trabajó.
  if (accounts.length) {
    const store = await resolveRiporSecretStore();
    await Promise.all(
      accounts.map(async (account) => {
        try {
          const token = await readGitHubToken(store, account);
          if (!token) throw new Error("falta su token: conéctala de nuevo (github connect)");
          const day = await githubDayFor({ account, token, dateYmd, timeZone: tz, known: opts.known, fetchImpl: opts.fetchImpl, dataDir });
          commits.push(...day.commits);
          prs.push(...day.prs);
          avisos.push(...day.avisos);
        } catch (e) {
          errores.push(`GitHub ${account.login}: ${errorLine(e)}`);
        }
      }),
    );
  }
  // Un mismo commit puede venir de una copia local, de Azure y de GitHub (un espejo): uno solo, con lo que sepa cada fuente.
  const bySha = new Map<string, Commit>();
  for (const c of commits) {
    const before = bySha.get(c.sha);
    const workItems = [...new Set([...(before?.workItems ?? []), ...c.workItems, ...boardRefs(`${c.message}\n${c.branch ?? ""}`, opts.known)])];
    bySha.set(c.sha, before ? { ...c, ...before, url: before.url ?? c.url, workItems } : { ...c, workItems });
  }
  const seenPr = new Set<string>();
  const uniquePrs = prs.filter((p) => (seenPr.has(`${p.url}:${p.event}`) ? false : (seenPr.add(`${p.url}:${p.event}`), true)));
  return { commits: [...bySha.values()].sort((a, b) => a.time.localeCompare(b.time)), prs: uniquePrs, errores, ...(avisos.length ? { avisos } : {}) };
}

/**
 * Lo del día para mostrar: cada commit y PR con su fuente, si el repo es privado y las Tasks o HU que nombra (por AB# o por el número
 * de una Task o HU de ese día). Un enlace a un repo privado solo lo abre quien tenga acceso: decirlo al usarlo como evidencia.
 */
export function devView(dev: NonNullable<Awaited<ReturnType<typeof devDay>>>, known: number[] = []) {
  const tasks = (own: number[] | undefined, text: string) => [...new Set([...(own ?? []), ...boardRefs(text, known)])];
  return {
    commits: dev.commits.map((c) => ({ repo: c.repo, commit: c.short, hora: c.time, mensaje: c.message, url: c.url, tasks: tasks(c.workItems, `${c.message}\n${c.branch ?? ""}`), fuente: c.source ?? "local", ...(c.branch ? { rama: c.branch } : {}), ...(c.account ? { cuenta: c.account } : {}), ...(c.privado ? { privado: true } : {}) })),
    prs: dev.prs.map((p) => ({ id: p.id, titulo: p.title, evento: p.event, repo: p.repo, url: p.url, tasks: tasks(p.workItems, p.title), fuente: p.source ?? "azure", ...(p.account ? { cuenta: p.account } : {}), ...(p.privado ? { privado: true } : {}) })),
    ...(dev.errores.length ? { errores: dev.errores } : {}),
    ...(dev.avisos?.length ? { avisos: dev.avisos } : {}),
  };
}

/** Busca en Azure los repos donde la persona subió cambios y los vincula (los ya vinculados se conservan). */
async function linkMine(a: Argv, dataDir?: string) {
  const days = Number(a.arg("--days") ?? 60);
  const orgs = await targetOrgs(a, dataDir);
  const cfg = (await loadDevConfig(dataDir)) ?? emptyConfig();
  const linked = new Map((cfg.azure ?? []).map((r) => [r.id, r]));
  const resumen: Array<{ organizacion: string; repos: number; tuyos: string[] }> = [];
  const errores: string[] = [];
  await Promise.all(
    orgs.map(async (org) => {
      try {
        const access = await resolveAzureAccess({ org, dataDir });
        const { all, mine } = await findMyAzureRepos({ ...access, days });
        for (const r of mine) linked.set(r.id, r);
        resumen.push({ organizacion: orgName(org), repos: all.length, tuyos: mine.map((r) => r.name) });
      } catch (e) {
        errores.push(`${orgName(org)}: ${errorLine(e)}`);
      }
    }),
  );
  const azure = [...linked.values()];
  await saveDevConfig({ ...cfg, azure }, dataDir);
  printJson({ organizaciones: resumen, vinculados: azure.map(show), ...(errores.length ? { errores } : {}) });
}

const show = (r: AzureRepoRef) => ({ id: r.id, nombre: r.name, proyecto: r.project, organizacion: orgName(r.org), url: r.webUrl });

async function listAll(a: Argv, dataDir?: string) {
  const orgs = await targetOrgs(a, dataDir);
  const linked = new Set(((await loadDevConfig(dataDir))?.azure ?? []).map((r) => r.id));
  const repos: Array<ReturnType<typeof show> & { vinculado: boolean }> = [];
  const errores: string[] = [];
  await Promise.all(
    orgs.map(async (org) => {
      try {
        const access = await resolveAzureAccess({ org, dataDir });
        for (const r of await listAzureRepos(access)) repos.push({ ...show(r), vinculado: linked.has(r.id) });
      } catch (e) {
        errores.push(`${orgName(org)}: ${errorLine(e)}`);
      }
    }),
  );
  printJson({ repos, ...(errores.length ? { errores } : {}) });
}

/** Vincula un repo de Azure por id, "proyecto/nombre" o nombre (si no es ambiguo). */
async function addOne(a: Argv, dataDir?: string) {
  const target = a.arg("--repo")?.trim();
  if (!target) throw new Error('dev add --repo "<id, proyecto/nombre o nombre>" [--org <url>]');
  const t = target.toLowerCase();
  const found: AzureRepoRef[] = [];
  for (const org of await targetOrgs(a, dataDir)) {
    const access = await resolveAzureAccess({ org, dataDir });
    for (const r of await listAzureRepos(access)) {
      if (r.id.toLowerCase() === t || `${r.project}/${r.name}`.toLowerCase() === t || r.name.toLowerCase() === t) found.push(r);
    }
  }
  if (!found.length) throw new Error(`No encontré el repo "${target}" en tus organizaciones de Azure.`);
  if (found.length > 1) throw new Error(`Hay ${found.length} repos llamados "${target}": indica el id o "proyecto/nombre" (${found.map((r) => `${r.project}/${r.name}`).join(", ")}).`);
  const cfg = (await loadDevConfig(dataDir)) ?? emptyConfig();
  const azure = [...(cfg.azure ?? []).filter((r) => r.id !== found[0].id), found[0]];
  await saveDevConfig({ ...cfg, azure }, dataDir);
  printJson({ vinculado: show(found[0]), total: azure.length });
}

export async function runDevCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "azure") return a.has("--all") ? listAll(a, dataDir) : linkMine(a, dataDir);
  if (sub === "add") return addOne(a, dataDir);
  if (sub === "scan") {
    const root = a.arg("--root");
    if (!root) throw new Error('dev scan --root "<carpeta con tus repos>" [--email <correo>] [--days 60]');
    const emails = [...new Set([...defaultAuthorEmails(), ...a.all("--email")].map((e) => e.toLowerCase()))];
    if (!emails.length) throw new Error("Sin correo de autor: indica --email <tu correo de git>.");
    const days = Number(a.arg("--days") ?? 60);
    const all = await findRepos(root);
    const mine = all.filter((r) => hasRecentCommits(r, emails, days));
    const prev = (await loadDevConfig(dataDir)) ?? emptyConfig();
    const repos = [...new Set([...prev.repos, ...mine])];
    await saveDevConfig({ ...prev, repos, authorEmails: [...new Set([...prev.authorEmails, ...emails])] }, dataDir);
    printJson({ reposEncontrados: all.length, conTusCommits: mine, total: repos.length, correosAutor: emails });
    return;
  }
  if (sub === "repos") {
    const cfg = await loadDevConfig(dataDir);
    printJson({ azure: (cfg?.azure ?? []).map(show), repos: cfg?.repos ?? [], correosAutor: cfg?.authorEmails ?? [] });
    return;
  }
  if (sub === "remove") {
    const target = a.arg("--repo");
    if (!target && !a.has("--all")) throw new Error('dev remove --repo "<id, nombre o ruta>" | --all');
    const cfg = await loadDevConfig(dataDir);
    if (!target) {
      if (cfg) await saveDevConfig({ ...cfg, repos: [], azure: [] }, dataDir);
      printJson({ quitados: (cfg?.repos.length ?? 0) + (cfg?.azure?.length ?? 0), azure: [], repos: [] });
      return;
    }
    if (!cfg) throw new Error("dev no está activo.");
    const t = target.toLowerCase();
    const repos = cfg.repos.filter((r) => r.toLowerCase() !== t && r.split(/[\\/]/).pop()!.toLowerCase() !== t);
    const azure = (cfg.azure ?? []).filter((r) => r.id.toLowerCase() !== t && r.name.toLowerCase() !== t && `${r.project}/${r.name}`.toLowerCase() !== t);
    await saveDevConfig({ ...cfg, repos, azure }, dataDir);
    printJson({ quitados: cfg.repos.length - repos.length + (cfg.azure ?? []).length - azure.length, azure: azure.map(show), repos });
    return;
  }
  if (sub === "day") {
    const dateYmd = dateArg(a);
    const r = await devDay(dateYmd, dataDir);
    if (!r) {
      printJson({ activo: false, siguiente: "Si la persona desarrolla: npm run linky -- dev azure (sus repos de Azure) o npm run linky -- github connect (su GitHub)" });
      return;
    }
    printJson({ fecha: dateYmd, ...devView(r) });
    return;
  }
  printUsage(`linky dev <azure|add|scan|repos|remove|day>   (opcional: solo si la persona desarrolla)
  azure [--days 60] [--org <url>]          busca en Azure (con tu token) los repos donde subiste cambios y los vincula
  azure --all [--org <url>]                todos los repos de Azure que tu token ve, con cuáles están vinculados
  add --repo "<id|proyecto/nombre|nombre>"  vincular otro repo de Azure
  repos                                     repos vinculados (mostrar a la persona)
  remove --repo "<id|nombre|ruta>"           quitar un repo que no es de trabajo
  day  [--date YYYY-MM-DD]                  commits (con enlace y Tasks AB#) y PRs del día, de Azure Repos y GitHub
  scan --root "<carpeta>" [--email <correo>] [--days 60]   repos en carpetas locales (solo CLI, repos fuera de Azure)`, sub);
}
