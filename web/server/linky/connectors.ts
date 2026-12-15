/**
 * Conectores de la persona (Azure, Google, Ripor, Google Chat, repositorios) sobre los comandos de Linky.
 * El estado sale de `doctor`; las credenciales nunca pasan por logs ni archivos: el token de Azure, la sesión de
 * Ripor pegada y la dirección iCal de Calendar viajan al CLI por variables de un solo uso y terminan cifrados
 * (llavero o bóveda).
 */
import { ICAL_INPUT_ENV } from "../../../agent/lib/calendar/ical.js";
import { RIPOR_SESSION_INPUT_ENV } from "../../../agent/lib/ripor/http/session.js";
import type { Connector, ConnectorsResponse, MeetingItem, ProfileForm } from "../../shared/protocol.js";
import { toMinutes } from "../../shared/schemas.js";
import type { UserRow } from "../store/db.js";
import { CLI_HINT, cliError } from "./cliError.js";
import { cli, serializedFor, withTempJson, type Workspace } from "./workspace.js";

type Check = { area: string; ok: boolean; detail?: string; fix?: string };

const CACHE_MS = 90_000;
const cache = new Map<string, { at: number; value: ConnectorsResponse }>();

/** Arreglo que se puede mostrar en la web: los del CLI ("npm run linky -- …") aquí se hacen con botones. */
const webFix = (fix?: string) => (fix && !CLI_HINT.test(fix) && !/\b(npm|npx)\b|playwright|\bgit pull\b/i.test(fix) ? fix : undefined);

/** Frase para una persona (sin prefijos del doctor, librerías ni comandos) y, si hace falta, el texto del estado. */
function sentence(id: Connector["id"], checks: Check[]): { text: string; label?: string } {
  const okAll = checks.length > 0 && checks.every((c) => c.ok);
  const bad = (re: RegExp) => !checks.some((c) => re.test(c.area) && c.ok) || checks.some((c) => re.test(c.area) && !c.ok);
  if (id === "google") return okAll ? { text: "Conectado: Linky lee tu Calendar y tu Gmail." } : { text: "Sin conectar: conecta tu cuenta de Google para leer Calendar y Gmail." };
  if (id === "chat") return okAll ? { text: "Conectado: el chat de reporte está configurado." } : { text: "Opcional: el chat de reporte no está configurado." };
  if (id === "dev") return okAll ? { text: `Conectado: ${checks[0]?.detail ?? "hay repositorios vinculados"}.` } : { text: "Opcional: aún no hay repositorios vinculados." };
  if (id === "ripor") {
    const noSession = bad(/^ripor sesión/);
    const noSetup = bad(/^ripor setup/);
    const journal = checks.some((c) => /^ripor journal/.test(c.area) && !c.ok);
    if (!checks.length || noSession || noSetup) {
      const what = noSession && noSetup ? "inicia sesión y elige tu proyecto" : noSession ? "inicia sesión" : "elige tu proyecto";
      return { text: `Falta configurar Ripor: ${checks.length ? what : "inicia sesión y elige tu proyecto"}.`, label: "Falta configurar" };
    }
    if (journal) return { text: "Hay un registro de Ripor sin confirmar: pídele al asistente que lo concilie antes de repetirlo.", label: "Revisar" };
    return { text: "Conectado: Ripor está listo para registrar tu día." };
  }
  return { text: "" };
}

function connector(id: Connector["id"], name: string, description: string, checks: Check[], optional: boolean): Connector {
  const { text, label } = sentence(id, checks);
  const bad = checks.filter((c) => !c.ok);
  const none = !checks.length;
  return {
    id,
    name,
    description,
    optional,
    state: none ? (optional ? "optional" : "disconnected") : bad.length === 0 ? "connected" : optional ? "optional" : bad.length === checks.length ? "disconnected" : "attention",
    details: text ? [text] : checks.map((c) => `${c.area}: ${c.detail ?? ""}`.trim()),
    fix: bad.map((c) => webFix(c.fix)).find(Boolean),
    issues: bad.length || none ? (text ? [text] : []) : [],
    ...(label && (bad.length || none) ? { label } : {}),
  };
}

/** Avisos generales (no son de un conector) en palabras claras: nada de nombres de librerías ni comandos. */
const PROBLEM_TEXT: Array<[RegExp, string]> = [
  [/^navegador/, "El navegador de Linky no está disponible en este servidor: Gmail y Google Chat funcionan solo desde Linky en tu equipo."],
  [/^llavero/, "El almacén de secretos del servidor no está disponible. Avisa a quien administra Linky."],
  [/^node/, "La versión de Node.js del servidor no es la recomendada. Avisa a quien administra Linky."],
  [/^procesos/, "Hay navegadores de Linky abiertos sin uso. Pídele al asistente que los cierre."],
  [/^linky/, "Hay una actualización de Linky. Avisa a quien administra Linky."],
];
const problemText = (c: Check) => PROBLEM_TEXT.find(([re]) => re.test(c.area))?.[1] ?? `${c.detail ?? c.area}${webFix(c.fix) ? ` — ${webFix(c.fix)}` : ""}`;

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

/** Google: con la dirección iCal, Calendar queda conectado aunque no haya sesión del navegador (Gmail, Chat). */
function googleConnector(checks: Check[]): Connector {
  const base = connector("google", "Google", "Calendar, Gmail y el acceso a Ripor con tu cuenta.", checks, false);
  const ical = checks.some((c) => c.area === "google calendar" && c.ok);
  const session = checks.some((c) => c.area === "google" && c.ok);
  if (!ical || session) return { ...base, calendarIcal: ical };
  return { ...base, state: "connected", details: ["Conectado: Linky lee tu Calendar con la dirección iCal."], fix: undefined, issues: [], calendarIcal: true };
}

export function mapDoctor(checks: Check[]): ConnectorsResponse {
  const by = (re: RegExp) => checks.filter((c) => re.test(c.area));
  const known = /^(azure|google|ripor|chat|dev)/;
  return {
    checkedAt: Date.now(),
    connectors: [
      azureConnector(by(/^azure(?! (sprint|ceco))/)),
      googleConnector(by(/^google/)),
      connector("ripor", "Ripor", "Reporte diario de horas.", by(/^ripor/), false),
      connector("chat", "Google Chat", "Mensajes de inicio y cierre de jornada (opcional).", by(/^chat/), true),
      connector("dev", "Repositorios", "Tus repos de Azure: commits y PR como evidencia, si desarrollas (opcional).", by(/^dev/), true),
    ],
    problems: [
      ...checks.filter((c) => !c.ok && !known.test(c.area)).map(problemText),
      // Reglas del área (sprint: E5, A4, E8, A7; HU: centro de costo): avisos generales en palabras claras.
      ...checks
        .filter((c) => /^azure (sprint|ceco)$/.test(c.area) && !c.ok)
        .flatMap((c) => (c.detail ?? "").split(" | ").filter(Boolean))
        .map((m) => `${m.replace(/\.$/, "")}. Pídele al asistente que lo revise: te muestra la vista previa del arreglo y lo aplica con tu aprobación.`),
    ],
  };
}

export function createConnectors() {
  async function status(user: UserRow, ws: Workspace, force = false): Promise<ConnectorsResponse> {
    const hit = cache.get(user.id);
    if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    // Al abrir la interfaz no se abre el navegador: la sesión de Google es la última que vio un comando. «Revisar» sí la
    // comprueba. Nunca va en la cola de la persona: una pregunta en el chat no espera a esta revisión.
    const r = await cli(ws, force ? ["doctor"] : ["doctor", "--no-browser"], { timeoutMs: 180_000 });
    const checks = ((r.json as { checks?: Check[] } | null)?.checks ?? []).filter((c) => c && typeof c.area === "string");
    if (!force && checks.length && !checks.some((c) => c.area === "google")) learnGoogle(user, ws);
    const value = checks.length ? mapDoctor(checks) : { ...mapDoctor([]), problems: [r.ok ? "Sin datos de doctor." : cliError(r.text)], unreadable: true };
    cache.set(user.id, { at: Date.now(), value });
    return value;
  }

  const invalidate = (user: UserRow) => cache.delete(user.id);

  /** Nunca se ha visto la sesión de Google de esta persona: se mira una vez por detrás y queda anotada. */
  const asked = new Set<string>();
  function learnGoogle(user: UserRow, ws: Workspace) {
    if (asked.has(user.id)) return;
    asked.add(user.id);
    void serializedFor(user.id, () => cli(ws, ["google", "status"], { timeoutMs: 60_000 })).then((r) => r.ok && invalidate(user), () => undefined);
  }

  async function connectAzure(user: UserRow, ws: Workspace, input: { organizationUrl: string; pat: string; primary: boolean }) {
    const args = ["azure", "connect", "--org", input.organizationUrl.trim().replace(/\/$/, "")];
    if (input.primary) args.push("--primary");
    const r = await cli(ws, args, { timeoutMs: 180_000, env: { LINKY_AZURE_PAT_INPUT: input.pat.trim() } });
    invalidate(user);
    return r;
  }

  async function login(user: UserRow, ws: Workspace, which: "google" | "ripor" | "chat") {
    const r = await serializedFor(user.id, () => cli(ws, [which, "login"], { timeoutMs: 600_000, waitsForPerson: true }));
    invalidate(user);
    return r;
  }

  /** Sesión de Ripor pegada (cabecera Cookie o «Copiar como cURL»): sin ventana, sirve en el servidor del área. */
  async function connectRipor(user: UserRow, ws: Workspace, session: string) {
    const r = await cli(ws, ["ripor", "login", "--paste"], { timeoutMs: 60_000, env: { [RIPOR_SESSION_INPUT_ENV]: session.trim() } });
    invalidate(user);
    return r;
  }

  /** Dirección secreta iCal de Google Calendar: Calendar sin navegador. */
  async function connectCalendar(user: UserRow, ws: Workspace, address: string) {
    const r = await cli(ws, ["calendar", "connect"], { timeoutMs: 60_000, env: { [ICAL_INPUT_ENV]: address.trim() } });
    invalidate(user);
    return r;
  }

  async function disconnectCalendar(user: UserRow, ws: Workspace) {
    const r = await cli(ws, ["calendar", "disconnect"], { timeoutMs: 60_000 });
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
    const r = await cli(ws, ["calendar", "meetings", ...(date ? ["--date", date] : [])], { timeoutMs: 180_000 });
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

  /** Busca con el token de Azure los repos donde la persona subió cambios y los vincula. */
  async function devAzureFind(user: UserRow, ws: Workspace) {
    const r = await cli(ws, ["dev", "azure"], { timeoutMs: 180_000 });
    invalidate(user);
    return r;
  }

  /** Todos los repos que su token ve, para vincular otro a mano. */
  async function devAzureAll(ws: Workspace) {
    return cli(ws, ["dev", "azure", "--all"], { timeoutMs: 120_000 });
  }

  async function devAdd(user: UserRow, ws: Workspace, repo: string) {
    const r = await cli(ws, ["dev", "add", "--repo", repo], { timeoutMs: 120_000 });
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

  return { status, invalidate, connectAzure, disconnectAzure, azureOrgs, login, logout, connectRipor, connectCalendar, disconnectCalendar, meetings, classifyMeeting, devRepos, devAzureFind, devAzureAll, devAdd, devRemove, saveProfile };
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
