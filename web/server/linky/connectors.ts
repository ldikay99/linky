/**
 * Conectores de la persona (Azure, Google, Ripor, Google Chat, repositorios) sobre los comandos de Linky.
 * El estado sale de `doctor`; las credenciales nunca pasan por logs ni archivos: el token de Azure viaja
 * al CLI por la variable de un solo uso LINKY_AZURE_PAT_INPUT y termina cifrado (llavero o bóveda).
 */
import type { Connector, ConnectorsResponse, MeetingItem, ProfileForm } from "../../shared/protocol.js";
import { toMinutes } from "../../shared/schemas.js";
import type { UserRow } from "../store/db.js";
import { CLI_HINT, cliError } from "./cliError.js";
import { cli, serializedFor, withTempJson, type Workspace } from "./workspace.js";

type Check = { area: string; ok: boolean; detail?: string; fix?: string };

const CACHE_MS = 90_000;
const cache = new Map<string, { at: number; value: ConnectorsResponse }>();

/** Arreglo que se puede mostrar en la web: los del CLI ("npm run linky -- …") aquí se hacen con botones. */
const webFix = (fix?: string) => (fix && !CLI_HINT.test(fix) ? fix : undefined);

function connector(id: Connector["id"], name: string, description: string, checks: Check[], optional: boolean): Connector {
  if (!checks.length) return { id, name, description, state: optional ? "optional" : "disconnected", details: [], optional };
  const bad = checks.filter((c) => !c.ok);
  return {
    id,
    name,
    description,
    optional,
    state: bad.length === 0 ? "connected" : bad.length === checks.length && !optional ? "disconnected" : "attention",
    details: checks.map((c) => `${c.area.replace(/^(azure|ripor) ?/, "") || c.area}: ${c.detail ?? ""}`.trim()),
    fix: bad.map((c) => webFix(c.fix)).find(Boolean),
    issues: bad.map((c) => `${c.area.replace(/^(azure|ripor) ?/, "") || c.area}: ${c.detail ?? ""}`.trim()),
  };
}

const orgName = (url: string) => url.replace(/^https:\/\/(dev\.azure\.com\/)?/, "").replace(/\.visualstudio\.com\/?$/, "").replace(/\/$/, "");

/**
 * Azure en palabras claras: qué organización está conectada (y si es la principal) y qué falta, sin mostrar
 * detalles técnicos del doctor (método del token, nombre de la persona, etc.).
 */
function azureConnector(checks: Check[]): Connector {
  const base = connector("azure", "Azure DevOps", "HU, Tasks y horas en tus organizaciones.", checks, false);
  if (!checks.length) return { ...base, hasOrg: false, profileDone: false, details: ["Aún no conectas ninguna organización de Azure."] };
  const orgs = checks.flatMap((c) => {
    const m = /^azure (https?:\/\/\S+?)( \(principal\))?$/.exec(c.area);
    return m ? [{ name: orgName(m[1]), primary: Boolean(m[2]), ok: c.ok }] : [];
  });
  const profile = checks.find((c) => c.area === "azure perfil");
  const profileDone = !!profile && !/^Sin onboarding/.test(profile.detail ?? "");
  const good = orgs.filter((o) => o.ok);
  const bad = orgs.filter((o) => !o.ok);
  const parts: string[] = [];
  if (good.length === 1 && good[0].primary) parts.push(`Conectado a ${good[0].name} como principal`);
  else if (good.length) parts.push(`Conectado a ${good.map((o) => (o.primary ? `${o.name} (principal)` : o.name)).join(" y ")}`);
  for (const o of bad) parts.push(`el token de ${o.name} no funciona: conéctala de nuevo`);
  if (!orgs.length) parts.push("aún no conectas ninguna organización de Azure");
  if (profile && !profileDone) parts.push("falta completar la configuración inicial (proyecto, rol y horario)");
  else if (profile && !profile.ok) parts.push(profile.detail ?? "revisa tu token");
  const line = parts.join(" · ");
  const label = good.length && !bad.length && profile && !profileDone ? "Falta configurar" : undefined;
  return { ...base, details: [line.charAt(0).toUpperCase() + line.slice(1)], hasOrg: good.length > 0, profileDone, ...(label ? { label } : {}) };
}

export function mapDoctor(checks: Check[]): ConnectorsResponse {
  const by = (re: RegExp) => checks.filter((c) => re.test(c.area));
  const known = /^(azure|google|ripor|chat|dev)/;
  return {
    checkedAt: Date.now(),
    connectors: [
      azureConnector(by(/^azure/)),
      connector("google", "Google", "Calendar, Gmail y el acceso a Ripor con tu cuenta.", by(/^google/), false),
      connector("ripor", "Ripor", "Reporte diario de horas.", by(/^ripor/), false),
      connector("chat", "Google Chat", "Mensajes de inicio y cierre de jornada (opcional).", by(/^chat/), true),
      connector("dev", "Repositorios", "Commits y PR como evidencia, si desarrollas (opcional).", by(/^dev/), true),
    ],
    problems: checks.filter((c) => !c.ok && !known.test(c.area)).map((c) => `${c.area}: ${c.detail ?? ""}${webFix(c.fix) ? ` — ${webFix(c.fix)}` : ""}`),
  };
}

export function createConnectors() {
  async function status(user: UserRow, ws: Workspace, force = false): Promise<ConnectorsResponse> {
    const hit = cache.get(user.id);
    if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const r = await serializedFor(user.id, () => cli(ws, ["doctor"], { timeoutMs: 180_000 }));
    const checks = ((r.json as { checks?: Check[] } | null)?.checks ?? []).filter((c) => c && typeof c.area === "string");
    const value = checks.length ? mapDoctor(checks) : { ...mapDoctor([]), problems: [r.ok ? "Sin datos de doctor." : cliError(r.text)] };
    cache.set(user.id, { at: Date.now(), value });
    return value;
  }

  const invalidate = (user: UserRow) => cache.delete(user.id);

  async function connectAzure(user: UserRow, ws: Workspace, input: { organizationUrl: string; pat: string; primary: boolean }) {
    const args = ["azure", "connect", "--org", input.organizationUrl.trim().replace(/\/$/, "")];
    if (input.primary) args.push("--primary");
    const r = await cli(ws, args, { timeoutMs: 180_000, env: { LINKY_AZURE_PAT_INPUT: input.pat.trim() } });
    invalidate(user);
    return r;
  }

  async function login(user: UserRow, ws: Workspace, which: "google" | "ripor" | "chat") {
    const r = await serializedFor(user.id, () => cli(ws, [which, "login"], { timeoutMs: 600_000 }));
    invalidate(user);
    return r;
  }

  async function logout(user: UserRow, ws: Workspace, which: "google" | "ripor") {
    const r = await serializedFor(user.id, () => cli(ws, [which, "logout"], { timeoutMs: 120_000 }));
    invalidate(user);
    return r;
  }

  async function disconnectAzure(user: UserRow, ws: Workspace, organizationUrl: string) {
    const r = await cli(ws, ["azure", "logout", "--org", organizationUrl.trim().replace(/\/$/, "")], { timeoutMs: 60_000 });
    invalidate(user);
    return r;
  }

  async function azureOrgs(ws: Workspace): Promise<{ primary: string | null; orgs: Array<{ organizationUrl: string; primary: boolean; status: string }> }> {
    const r = await cli(ws, ["azure", "orgs"], { timeoutMs: 60_000 });
    const j = r.json as { primary?: string | null; orgs?: Array<{ organizationUrl: string; primary?: boolean; status?: string }> } | null;
    return {
      primary: j?.primary ?? null,
      orgs: (j?.orgs ?? []).map((o) => ({ organizationUrl: o.organizationUrl, primary: Boolean(o.primary), status: String(o.status ?? "") })),
    };
  }

  async function meetings(user: UserRow, ws: Workspace, date?: string): Promise<{ items: MeetingItem[]; error?: string }> {
    const r = await serializedFor(user.id, () => cli(ws, ["calendar", "meetings", ...(date ? ["--date", date] : [])], { timeoutMs: 180_000 }));
    if (!r.ok || !r.json) return { items: [], error: cliError(r.text) };
    const j = r.json as Record<string, unknown>;
    const titles = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : String((x as { title?: string; titulo?: string }).title ?? (x as { titulo?: string }).titulo ?? ""))).filter(Boolean) : []);
    const items: MeetingItem[] = [
      ...titles(j.sinConfirmar ?? j.pendientes ?? j.unconfirmed).map((title) => ({ title, status: "pending" as const })),
      ...titles(j.confirmadas ?? j.confirmed).map((title) => ({ title, status: "confirmed" as const })),
      ...titles(j.ignoradas ?? j.ignored).map((title) => ({ title, status: "ignored" as const })),
    ];
    return { items };
  }

  async function classifyMeeting(ws: Workspace, title: string, action: "confirm" | "ignore") {
    return cli(ws, ["calendar", action, "--title", title], { timeoutMs: 60_000 });
  }

  async function devRepos(ws: Workspace) {
    return cli(ws, ["dev", "repos"], { timeoutMs: 60_000 });
  }

  async function devScan(user: UserRow, ws: Workspace, root: string) {
    const r = await cli(ws, ["dev", "scan", "--root", root], { timeoutMs: 180_000 });
    invalidate(user);
    return r;
  }

  async function devRemove(user: UserRow, ws: Workspace, name: string) {
    const r = await cli(ws, ["dev", "remove", "--repo", name], { timeoutMs: 60_000 });
    invalidate(user);
    return r;
  }

  async function saveProfile(user: UserRow, ws: Workspace, form: ProfileForm) {
    // Vencimiento del PAT: se relee del correo de Azure al guardar; el onboarding toma el registrado o sigue sin él.
    await cli(ws, ["azure", "expires", "--from-mail"], { timeoutMs: 120_000 }).catch(() => null);
    const r = await withTempJson(ws, onboardingAnswers(form), (file) => cli(ws, ["onboarding", "--answers", file], { timeoutMs: 180_000 }));
    invalidate(user);
    return r;
  }

  return { status, invalidate, connectAzure, disconnectAzure, azureOrgs, login, logout, meetings, classifyMeeting, devRepos, devScan, devRemove, saveProfile };
}

/** Respuestas del onboarding a partir del formulario. El vencimiento del PAT no se le pregunta a la persona. */
export function onboardingAnswers(form: ProfileForm) {
  return {
    organizationUrl: form.organizationUrl,
    project: form.project,
    occupation: form.occupation,
    projectContext: form.projectContext,
    assignedDisplayName: form.assignedDisplayName,
    responsibleTag: form.responsibleTag || undefined,
    huCreation: form.huCreation,
    taskDelivery: "same_user",
    taskClose: form.taskClose,
    huClose: form.huClose,
    mondayToThursday: form.mondayToThursday,
    friday: form.friday,
    lunchStart: form.lunchStart,
    lunchEnd: form.lunchEnd,
    lunchMinutes: toMinutes(form.lunchEnd) - toMinutes(form.lunchStart),
    confirmScheduleInterpretation: true,
    scopeChoice: "full_access",
    fullAccessAcknowledged: true,
    confirmDeviceTimeZone: true,
  };
}

export type Connectors = ReturnType<typeof createConnectors>;
