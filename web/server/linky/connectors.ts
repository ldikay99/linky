/**
 * Conectores de la persona (Azure, Google, Ripor, Google Chat, repositorios de Azure y GitHub) sobre los comandos de Linky.
 * El estado sale de `doctor`; las credenciales nunca pasan por logs ni archivos: el token de Azure, la sesión de
 * Ripor pegada, la dirección iCal de Calendar y el token de GitHub viajan al CLI por variables de un solo uso y terminan cifrados
 * (llavero o bóveda).
 */
import { ICAL_INPUT_ENV } from "../../../agent/lib/calendar/ical.js";
import { RIPOR_SESSION_INPUT_ENV } from "../../../agent/lib/ripor/http/session.js";
import { GITHUB_CLIENT_ID_ENV, GITHUB_TOKEN_INPUT_ENV } from "../../../agent/lib/dev/github.js";
import type { Connector, ConnectorId, ConnectorsResponse, GitHubAccountView, MeetingItem, ProfileForm } from "../../shared/protocol.js";
import { toMinutes } from "../../shared/schemas.js";
import type { UserRow } from "../store/db.js";
import { CLI_HINT, cliError } from "./cliError.js";
import { cli, serializedFor, withTempJson, type CliResult, type Workspace } from "./workspace.js";

type Fallo = "falta" | "vencida" | "sin_respuesta" | "revisar";
type Check = { area: string; ok: boolean; detail?: string; fix?: string; fallo?: Fallo; cuenta?: string; vence?: string; navegador?: boolean };

const CACHE_MS = 90_000;
/** Tiempo total para guardar el perfil (la interfaz espera un poco más antes de decir que no alcanzó). */
export const PROFILE_TIMEOUT_MS = 60_000;
export const CONNECTOR_IDS = ["azure", "google", "ripor", "chat", "dev", "github"] as const satisfies readonly ConnectorId[];

/** Arreglo que se puede mostrar en la web: los del CLI ("npm run linky -- …") aquí se hacen con botones. */
const webFix = (fix?: string) => (fix && !CLI_HINT.test(fix) && !/\b(npm|npx)\b|playwright|\bgit pull\b/i.test(fix) ? fix : undefined);

const INFO: Record<ConnectorId, { name: string; description: string; optional: boolean }> = {
  azure: { name: "Azure DevOps", description: "HU, Tasks y horas en tus organizaciones.", optional: false },
  google: { name: "Google", description: "Calendar, Gmail y el acceso a Ripor con tu cuenta.", optional: false },
  ripor: { name: "Ripor", description: "Reporte diario de horas.", optional: false },
  chat: { name: "Google Chat", description: "Mensajes de inicio y cierre de jornada (opcional).", optional: true },
  dev: { name: "Repositorios", description: "Tus repos de Azure: commits y PR como evidencia, si desarrollas (opcional).", optional: true },
  github: { name: "GitHub", description: "Tus commits y PR en GitHub, de empresa o personales, como evidencia (opcional). Linky solo lee.", optional: true },
};
/** Comprobaciones del diagnóstico que son de cada conector. */
const AREA: Record<ConnectorId, RegExp> = { azure: /^azure(?! (sprint|ceco))/, google: /^google/, ripor: /^ripor/, chat: /^chat/, dev: /^dev/, github: /^github /};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** El servicio no contestó: lo conectado sigue guardado, así que nunca se muestra como desconectado. */
const noAnswer = (name: string) => `${name} no respondió al revisarlo. Tu conexión sigue guardada; revisa de nuevo en un momento.`;

/** Frase para una persona (sin prefijos del doctor, librerías ni comandos) y, si hace falta, el texto del estado. */
function sentence(id: ConnectorId, checks: Check[]): { text: string; label?: string; broken?: boolean } {
  const okAll = checks.length > 0 && checks.every((c) => c.ok);
  const failed = (re: RegExp) => checks.find((c) => re.test(c.area) && !c.ok);
  const bad = (re: RegExp) => !checks.some((c) => re.test(c.area) && c.ok) || Boolean(failed(re));
  if (id === "google") return okAll ? { text: "Conectado: Linky lee tu Calendar y tu Gmail." } : { text: "Sin conectar: conecta tu cuenta de Google para leer Calendar y Gmail." };
  if (id === "chat") {
    if (okAll) return { text: `Conectado: ${checks[0]?.cuenta ?? "el chat de reporte está configurado"}.` };
    if (checks.some((c) => c.fallo === "vencida")) return { text: "El chat de reporte está elegido, pero tu sesión de Google se cerró: vuelve a iniciarla en Google.", label: "Revisar", broken: true };
    return { text: "Opcional: el chat de reporte no está configurado." };
  }
  if (id === "dev") {
    if (okAll) return { text: `Conectado: ${checks[0]?.detail ?? "hay repositorios vinculados"}.` };
    if (checks.some((c) => c.fallo === "sin_respuesta")) return { text: noAnswer("Azure Repos"), label: "Sin respuesta", broken: true };
    if (checks.some((c) => c.fallo === "vencida")) return { text: "Tus repositorios están vinculados, pero el token de Azure no funciona: conéctalo de nuevo en Azure DevOps.", label: "Revisar", broken: true };
    if (checks.length) return { text: `${capital(checks[0].detail ?? "Hay repositorios que tu token ya no ve")}. Vuelve a buscarlos en Azure.`, label: "Revisar", broken: true };
    return { text: "Opcional: aún no hay repositorios vinculados." };
  }
  if (id === "ripor") {
    const session = failed(/^ripor sesión/);
    const noSetup = bad(/^ripor setup/);
    const journal = failed(/^ripor journal/);
    if (session?.fallo === "sin_respuesta") return { text: noAnswer("Ripor"), label: "Sin respuesta", broken: true };
    if (session?.fallo === "vencida") return { text: `Tu sesión de Ripor venció: vuelve a iniciarla${noSetup ? " y elige tu proyecto" : ""}.`, label: "Sesión vencida", broken: true };
    const noSession = bad(/^ripor sesión/);
    if (!checks.length || noSession || noSetup) {
      const what = noSession && noSetup ? "inicia sesión y elige tu proyecto" : noSession ? "inicia sesión" : "elige tu proyecto";
      return { text: `Falta configurar Ripor: ${checks.length ? what : "inicia sesión y elige tu proyecto"}.`, label: "Falta configurar" };
    }
    if (journal) return { text: "Hay un registro de Ripor sin confirmar: pídele al asistente que lo concilie antes de repetirlo.", label: "Revisar", broken: true };
    return { text: "Conectado: Ripor está listo para registrar tu día." };
  }
  return { text: "" };
}

function connector(id: ConnectorId, checks: Check[]): Connector {
  const { name, description, optional } = INFO[id];
  const { text, label, broken } = sentence(id, checks);
  const bad = checks.filter((c) => !c.ok);
  const none = !checks.length;
  const account = checks.find((c) => c.cuenta)?.cuenta;
  return {
    id,
    name,
    description,
    optional,
    state: none ? (optional ? "optional" : "disconnected") : bad.length === 0 ? "connected" : broken ? "attention" : optional ? "optional" : bad.length === checks.length ? "disconnected" : "attention",
    details: text ? [text] : checks.map((c) => `${c.area}: ${c.detail ?? ""}`.trim()),
    fix: bad.map((c) => webFix(c.fix)).find(Boolean),
    issues: bad.length || none ? (text ? [text] : []) : [],
    ...(label && (bad.length || none) ? { label } : {}),
    ...(broken ? { error: text } : {}),
    ...(id === "ripor" ? { riporSession: checks.some((c) => /^ripor sesión/.test(c.area) && c.ok) } : {}),
    ...(account ? { account } : {}),
    checkedAt: Date.now(),
  };
}

/** Avisos generales (no son de un conector) en palabras claras: nada de nombres de librerías ni comandos. */
const PROBLEM_TEXT: Array<[RegExp, string]> = [
  [/^navegador/, "El navegador de Linky no está disponible: instala Google Chrome en este equipo."],
  [/^llavero/, "El almacén de secretos del servidor no está disponible. Avisa a quien administra Linky."],
  [/^node/, "La versión de Node.js del servidor no es la recomendada. Avisa a quien administra Linky."],
  [/^procesos/, "Hay navegadores de Linky abiertos sin uso. Pídele al asistente que los cierre."],
  [/^linky/, "Hay una actualización de Linky. Avisa a quien administra Linky."],
];
const problemText = (c: Check) => PROBLEM_TEXT.find(([re]) => re.test(c.area))?.[1] ?? `${c.detail ?? c.area}${webFix(c.fix) ? ` — ${webFix(c.fix)}` : ""}`;

const orgName = (url: string) => url.replace(/^https:\/\/(dev\.azure\.com\/)?/, "").replace(/\.visualstudio\.com\/?$/, "").replace(/\/$/, "");
/** Días antes del vencimiento en que el conector lo avisa. */
const EXPIRES_SOON_DAYS = 7;
const daysLeft = (ymd: string) => Math.ceil((Date.parse(`${ymd}T23:59:59-05:00`) - Date.now()) / 86_400_000);

/**
 * Azure en palabras claras: qué organización está conectada (y si es la principal) y qué falta, sin mostrar
 * detalles técnicos del doctor (método del token, nombre de la persona, etc.).
 */
function azureConnector(checks: Check[]): Connector {
  const base = connector("azure", checks);
  if (!checks.length) return { ...base, hasOrg: false, profileDone: false, orgs: [], details: ["Aún no conectas ninguna organización de Azure."] };
  const orgs = checks.flatMap((c) => {
    const m = /^azure (https?:\/\/\S+?)( \(principal\))?$/.exec(c.area);
    if (!m) return [];
    const silent = !c.ok && c.fallo === "sin_respuesta";
    return [{ organizationUrl: m[1], name: orgName(m[1]), primary: Boolean(m[2]), state: c.ok ? ("connected" as const) : silent ? ("unanswered" as const) : ("expired" as const), ...(c.cuenta ? { account: c.cuenta } : {}), ...(c.vence ? { expiresOn: c.vence } : {}) }];
  });
  const profile = checks.find((c) => c.area === "azure perfil");
  const profileDone = !!profile && !/^Sin onboarding/.test(profile.detail ?? "");
  const good = orgs.filter((o) => o.state === "connected");
  const bad = orgs.filter((o) => o.state === "expired");
  const silent = orgs.filter((o) => o.state === "unanswered");
  const soon = good.filter((o) => o.expiresOn && daysLeft(o.expiresOn) <= EXPIRES_SOON_DAYS);
  const parts: string[] = [];
  if (good.length === 1 && good[0].primary) parts.push(`Conectado a ${good[0].name} como principal`);
  else if (good.length) parts.push(`Conectado a ${good.map((o) => (o.primary ? `${o.name} (principal)` : o.name)).join(" y ")}`);
  for (const o of bad) parts.push(`el token de ${o.name} no funciona: conéctala de nuevo`);
  for (const o of silent) parts.push(`${o.name} no respondió al revisarla; tu token sigue guardado`);
  for (const o of soon) parts.push(`el token de ${o.name} vence ${daysLeft(o.expiresOn!) <= 0 ? "hoy" : `en ${daysLeft(o.expiresOn!)} día${daysLeft(o.expiresOn!) === 1 ? "" : "s"}`}: crea otro y conéctala de nuevo`);
  if (!orgs.length) parts.push("aún no conectas ninguna organización de Azure");
  if (orgs.length && profile && !profileDone) parts.push("lee Azure con tu token; para registrar tu día falta la configuración inicial (proyecto y horario)");
  else if (profile && !profile.ok && !soon.length) parts.push(profile.detail ?? "revisa tu token");
  const broken = bad.length ? "Token vencido" : silent.length ? "Sin respuesta" : soon.length ? "Por vencer" : undefined;
  const label = broken ?? (good.length && profile && !profileDone ? "Falta configurar" : undefined);
  const first = orgs.find((o) => o.primary) ?? orgs[0];
  return {
    ...base,
    state: !orgs.length ? "disconnected" : broken ? "attention" : base.state,
    details: [capital(parts.join(" · "))],
    hasOrg: good.length + silent.length > 0,
    profileDone,
    orgs,
    ...(first?.account ? { account: first.account } : {}),
    ...(first?.expiresOn ? { expiresOn: first.expiresOn } : {}),
    ...(label ? { label } : {}),
    ...(broken ? { error: capital(parts.slice(good.length ? 1 : 0).join(" · ")) } : {}),
  };
}

/**
 * Google en dos partes, porque cada una se conecta y se cae por su lado: Calendar (por la dirección iCal o con la sesión)
 * y Gmail (solo con la sesión). Con la dirección iCal, Calendar queda conectado aunque no haya sesión.
 */
function googleConnector(checks: Check[]): Connector {
  const base = connector("google", checks);
  const ical = checks.find((c) => c.area === "google calendar");
  const account = checks.find((c) => c.area === "google cuenta");
  if (account) {
    const text = account.ok ? "Con tu cuenta de Google" : account.fallo === "vencida" ? "Tu permiso de Google venció o lo quitaste: vuelve a conectar tu cuenta." : noAnswer("Google");
    const state = account.ok ? ("connected" as const) : ("attention" as const);
    return {
      ...base,
      state,
      details: [account.ok ? "Conectado: Linky lee tu Calendar y tu Gmail." : text],
      parts: ["Calendar", "Gmail"].map((name) => ({ name, state, text: account.ok ? text : account.fallo === "vencida" ? "Sin permiso" : "Sin respuesta" })),
      fix: undefined,
      issues: account.ok ? [] : [text],
      calendarIcal: Boolean(ical),
      googleSession: false,
      googleAccount: true,
      ...(account.cuenta ? { account: account.cuenta } : {}),
      ...(account.ok ? { error: undefined, label: undefined } : { error: text, label: account.fallo === "vencida" ? "Permiso vencido" : "Sin respuesta" }),
    };
  }
  const bridge = checks.find((c) => c.area === "google puente");
  if (bridge) {
    // Lo que Google no dejó leer aparece con su nombre en el detalle del diagnóstico.
    const off = bridge.fallo === "vencida";
    const denied = (name: string) => bridge.fallo === "revisar" && (bridge.detail ?? "").includes(name);
    const parts = ["Calendar", "Gmail", "Hojas de cálculo"].map((name) => ({ name, state: off || denied(name) ? ("attention" as const) : ("connected" as const), text: off ? (bridge.navegador ? "Por actualizar" : "Dejó de llegar") : denied(name) ? "Sin permiso" : "Con tu cuenta de Google" }));
    const text = off
      ? bridge.navegador
        ? "Tus datos de Google no están al día: se actualizan mientras tienes Linky abierta. Pulsa «Actualizar Google»."
        : "Tu Google dejó de enviarle datos a Linky: vuelve a conectarlo."
      : !bridge.ok
        ? "Google no dio todos los permisos: vuelve a conectarlo y deja marcadas todas las casillas."
        : `Conectado: Linky lee tu Calendar, tus correos del día y tus hojas de cálculo.${bridge.navegador ? " Se actualiza mientras la tienes abierta." : ""}`;
    return { ...base, state: bridge.ok ? "connected" : "attention", details: [text], parts, fix: undefined, issues: bridge.ok ? [] : [text], error: bridge.ok ? undefined : text, label: bridge.ok ? undefined : off ? (bridge.navegador ? "Por actualizar" : "Sin señal") : "Faltan permisos", calendarIcal: Boolean(ical), googleSession: false, googleBridge: true, ...(bridge.navegador ? { googleByBrowser: true } : {}), ...(bridge.cuenta ? { account: bridge.cuenta } : {}) };
  }
  const session = checks.some((c) => c.area === "google" && c.ok);
  const calendar = session || ical?.ok === true;
  const icalText = ical && !ical.ok ? (ical.fallo === "vencida" ? "La dirección de Calendar ya no funciona (se restableció o se borró): copia la nueva y conéctala." : noAnswer("Google Calendar")) : undefined;
  const parts: Connector["parts"] = [
    { name: "Calendar", state: calendar ? "connected" : ical ? "attention" : "disconnected", text: session ? "Con tu sesión de Google" : ical?.ok ? "Con la dirección iCal" : (icalText ?? "Sin conectar") },
    { name: "Gmail", state: session ? "connected" : "disconnected", text: session ? "Con tu sesión de Google" : "Sin conectar: necesita tu sesión de Google" },
  ];
  const rest = { ...base, parts, calendarIcal: Boolean(ical), googleSession: session };
  if (session || !ical) return rest;
  if (ical.ok) return { ...rest, state: "connected", details: ["Conectado: Linky lee tu Calendar con la dirección iCal."], fix: undefined, issues: [], error: undefined };
  return { ...rest, state: "attention", label: ical.fallo === "vencida" ? "Revisar" : "Sin respuesta", details: [icalText!], fix: undefined, issues: [icalText!], error: icalText };
}

/** GitHub: cada cuenta (de empresa o personal) con su estado, su vencimiento si GitHub lo informa y qué alcanza. */
function githubConnector(checks: Check[]): Connector {
  const base = connector("github", checks);
  const accounts: GitHubAccountView[] = checks.flatMap((c) => {
    const m = /^github (\S+)\/(\S+)$/.exec(c.area);
    if (!m) return [];
    const state = c.ok || c.fallo === "revisar" ? ("connected" as const) : c.fallo === "sin_respuesta" ? ("unanswered" as const) : ("expired" as const);
    return [{ host: m[1], login: m[2], state, ...(c.vence ? { expiresOn: c.vence } : {}), ...(c.detail ? { detail: c.detail } : {}) }];
  });
  if (!accounts.length) return { ...base, state: "optional", details: ["Opcional: conecta tu GitHub si subes código ahí, con tu cuenta de empresa o la personal."], githubAccounts: [] };
  const name = (a: GitHubAccountView) => (a.host === "github.com" ? a.login : `${a.login} (${a.host})`);
  const good = accounts.filter((a) => a.state === "connected");
  const bad = accounts.filter((a) => a.state === "expired");
  const silent = accounts.filter((a) => a.state === "unanswered");
  const soon = checks.filter((c) => c.fallo === "revisar");
  const parts = [
    ...(good.length ? [`Conectado como ${good.map(name).join(" y ")}`] : []),
    ...bad.map((a) => `el acceso de ${name(a)} no funciona: conéctala de nuevo`),
    ...silent.map((a) => `GitHub no respondió al revisar ${name(a)}; su acceso sigue guardado`),
    ...soon.map((c) => (c.detail ?? "").replace(/^El acceso/, "el acceso")),
  ];
  const label = bad.length ? "Acceso vencido" : silent.length ? "Sin respuesta" : soon.length ? "Por vencer" : undefined;
  return {
    ...base,
    state: bad.length || silent.length || soon.length ? "attention" : "connected",
    details: [capital(parts.join(" · "))],
    githubAccounts: accounts,
    account: good.map((a) => a.login).join(", ") || undefined,
    ...(accounts.find((a) => a.expiresOn) ? { expiresOn: accounts.find((a) => a.expiresOn)!.expiresOn } : {}),
    ...(label ? { label, error: capital(parts.slice(good.length ? 1 : 0).join(" · ")) } : { label: undefined, error: undefined }),
  };
}

/** El estado de un conector a partir de las comprobaciones del diagnóstico. */
export function mapConnector(id: ConnectorId, checks: Check[]): Connector {
  const own = checks.filter((c) => AREA[id].test(c.area));
  return id === "azure" ? azureConnector(own) : id === "google" ? googleConnector(own) : id === "github" ? githubConnector(own) : connector(id, own);
}

/** Avisos que no son de un conector: el servidor y las reglas del área sobre el sprint. */
function problemsOf(checks: Check[]): string[] {
  return [
    ...checks.filter((c) => !c.ok && !/^(azure|google|ripor|chat|dev|github)/.test(c.area)).map(problemText),
    // Reglas del área (sprint: E5, A4, E8, A7; HU: centro de costo): avisos generales en palabras claras.
    ...checks
      .filter((c) => /^azure (sprint|ceco)$/.test(c.area) && !c.ok && !c.fallo)
      .flatMap((c) => (c.detail ?? "").split(" | ").filter(Boolean))
      .map((m) => `${m.replace(/\.$/, "")}. Pídele al asistente que lo revise: te muestra la vista previa del arreglo y lo aplica con tu aprobación.`),
  ];
}

export function mapDoctor(checks: Check[]): ConnectorsResponse {
  return { checkedAt: Date.now(), connectors: CONNECTOR_IDS.map((id) => mapConnector(id, checks)), problems: problemsOf(checks) };
}

export function createConnectors() {
  /** Lo último que se leyó de cada persona, por conector: una lectura fallida no borra lo que ya se sabía. */
  const known = new Map<string, Map<ConnectorId, Connector>>();
  const problems = new Map<string, { at: number; list: string[] }>();
  const stale = new Set<string>();
  const running = new Map<string, Promise<unknown>>();
  const of = (user: UserRow) => known.get(user.id) ?? known.set(user.id, new Map()).get(user.id)!;
  const fresh = (at: number | undefined, key: string) => at !== undefined && !stale.has(key) && Date.now() - at < CACHE_MS;
  /** La misma lectura pedida dos veces a la vez (el panel y la barra lateral) se hace una sola vez. */
  const once = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const now = running.get(key) as Promise<T> | undefined;
    if (now) return now;
    const p = fn().finally(() => running.delete(key));
    running.set(key, p);
    return p;
  };

  async function doctor(ws: Workspace, part: string | null, force: boolean): Promise<{ checks: Check[]; error?: string }> {
    // Al abrir la interfaz no se abre el navegador: la sesión de Google es la última que vio un comando. «Revisar» sí la
    // comprueba. Nunca va en la cola de la persona: una pregunta en el chat no espera a esta revisión.
    const r = await cli(ws, ["doctor", ...(part ? ["--only", part] : []), ...(force ? [] : ["--no-browser"])], { timeoutMs: 180_000 });
    const list = (r.json as { checks?: Check[] } | null)?.checks;
    if (!Array.isArray(list)) return { checks: [], error: r.ok ? "Sin datos del diagnóstico." : cliError(r.text) };
    return { checks: list.filter((c) => c && typeof c.area === "string") };
  }

  /** Un conector. Si la revisión no se pudo hacer, se devuelve lo último que se supo con el aviso, nunca «Sin conectar». */
  function one(user: UserRow, ws: Workspace, id: ConnectorId, force = false): Promise<Connector> {
    const key = `${user.id}:${id}`;
    const hit = of(user).get(id);
    if (!force && hit && fresh(hit.checkedAt, key)) return Promise.resolve(hit);
    return once(`${key}:${force}`, async () => {
      const r = await doctor(ws, id, force);
      if (r.error) {
        const before = of(user).get(id);
        const error = `No se pudo revisar ahora (${r.error.replace(/\.$/, "")}).`;
        return before ? { ...before, error } : { ...mapConnector(id, []), state: "attention", label: "Sin respuesta", details: [error], issues: [error], error };
      }
      if (id === "google" && !force && !r.checks.some((c) => /^google( cuenta| puente)?$/.test(c.area))) learnGoogle(user, ws);
      const value = mapConnector(id, r.checks);
      of(user).set(id, value);
      stale.delete(key);
      return value;
    });
  }

  /** Avisos del servidor y de las reglas del área. */
  async function notices(user: UserRow, ws: Workspace, force = false): Promise<{ problems: string[]; checkedAt: number }> {
    const hit = problems.get(user.id);
    if (!force && hit && fresh(hit.at, user.id)) return { problems: hit.list, checkedAt: hit.at };
    const r = await once(`${user.id}:avisos`, () => doctor(ws, "avisos", false));
    const value = { at: Date.now(), list: r.error ? [] : problemsOf(r.checks) };
    if (!r.error) problems.set(user.id, value);
    return { problems: value.list, checkedAt: value.at };
  }

  /** Todos los conectores con una sola revisión. */
  async function status(user: UserRow, ws: Workspace, force = false): Promise<ConnectorsResponse> {
    const own = of(user);
    const hit = problems.get(user.id);
    if (!force && hit && fresh(hit.at, user.id) && CONNECTOR_IDS.every((id) => fresh(own.get(id)?.checkedAt, `${user.id}:${id}`))) {
      return { connectors: CONNECTOR_IDS.map((id) => own.get(id)!), checkedAt: hit.at, problems: hit.list };
    }
    const r = await once(`${user.id}:todo:${force}`, () => doctor(ws, null, force));
    if (r.error) {
      const error = `No se pudo revisar ahora (${r.error.replace(/\.$/, "")}).`;
      return {
        connectors: CONNECTOR_IDS.map((id) => (own.get(id) ? { ...own.get(id)!, error } : { ...mapConnector(id, []), state: "attention" as const, label: "Sin respuesta", details: [error], issues: [error], error })),
        checkedAt: Date.now(),
        problems: [r.error],
        unreadable: true,
      };
    }
    if (!force && !r.checks.some((c) => /^google( cuenta| puente)?$/.test(c.area))) learnGoogle(user, ws);
    const value = mapDoctor(r.checks);
    for (const c of value.connectors) {
      own.set(c.id, c);
      stale.delete(`${user.id}:${c.id}`);
    }
    problems.set(user.id, { at: value.checkedAt, list: value.problems });
    stale.delete(user.id);
    return value;
  }

  /** Lo guardado deja de servir (todo, o solo lo de los conectores indicados). Se conserva por si la próxima lectura falla. */
  const invalidate = (user: UserRow, ...ids: ConnectorId[]) => {
    for (const id of ids.length ? ids : CONNECTOR_IDS) stale.add(`${user.id}:${id}`);
    if (!ids.length || ids.includes("azure")) stale.add(user.id);
  };
  /** Desconectado a propósito: lo que se sabía de él ya no vale ni como último dato. */
  const forget = (user: UserRow, ...ids: ConnectorId[]) => {
    for (const id of ids.length ? ids : CONNECTOR_IDS) of(user).delete(id);
    invalidate(user, ...ids);
  };

  /** Nunca se ha visto la sesión de Google de esta persona: se mira una vez por detrás y queda anotada. */
  const asked = new Set<string>();
  function learnGoogle(user: UserRow, ws: Workspace) {
    if (asked.has(user.id) || ws.env.LINKY_NO_BROWSER) return;
    asked.add(user.id);
    void serializedFor(user.id, () => cli(ws, ["google", "status"], { timeoutMs: 60_000 })).then((r) => r.ok && invalidate(user, "google"), () => undefined);
  }

  /** Lo último que se supo de cada conector, en una línea y sin revisar nada. Vacío si aún no se ha mirado. */
  const lines = (user: UserRow) => CONNECTOR_IDS.flatMap((id) => {
    const c = known.get(user.id)?.get(id);
    return c ? [`${c.name}: ${c.details.join(" ") || (c.state === "connected" ? "conectado" : "sin conectar")}`] : [];
  });

  /** Lecturas del vencimiento que siguen en segundo plano (las pruebas y el apagado las esperan). */
  const expiries = new Set<Promise<unknown>>();
  const settled = () => Promise.allSettled([...expiries]).then(() => undefined);

  /**
   * Valida y guarda el token sin hacer esperar a la persona por el correo de Azure (leerlo puede tardar medio minuto): el
   * vencimiento se lee después, en segundo plano y en su cola, solo si tiene Google conectado.
   */
  async function connectAzure(user: UserRow, ws: Workspace, input: { organizationUrl: string; pat: string; primary: boolean }) {
    const org = input.organizationUrl.trim().replace(/\/$/, "");
    const args = ["azure", "connect", "--org", org, "--no-mail"];
    if (input.primary) args.push("--primary");
    const r = await cli(ws, args, { timeoutMs: 180_000, env: { LINKY_AZURE_PAT_INPUT: input.pat.trim() } });
    invalidate(user, "azure", "dev");
    if (r.ok && of(user).get("google")?.state === "connected") {
      const later = serializedFor(user.id, () => cli(ws, ["azure", "expires", "--from-mail", "--org", org], { timeoutMs: 180_000 }));
      expiries.add(later);
      void later.then((x) => x.ok && invalidate(user, "azure"), () => undefined).finally(() => expiries.delete(later));
    }
    return r;
  }

  async function login(user: UserRow, ws: Workspace, which: "google" | "ripor" | "chat") {
    const r = await serializedFor(user.id, () => cli(ws, [which, "login"], { timeoutMs: 600_000, waitsForPerson: true }));
    invalidate(user, "google", "ripor", "chat");
    return r;
  }

  /** Sesión de Ripor pegada (cabecera Cookie o «Copiar como cURL»): sin ventana, sirve en el servidor del área. */
  async function connectRipor(user: UserRow, ws: Workspace, session: string) {
    const r = await cli(ws, ["ripor", "login", "--paste"], { timeoutMs: 60_000, env: { [RIPOR_SESSION_INPUT_ENV]: session.trim() } });
    invalidate(user, "ripor");
    return r;
  }

  /** Dirección secreta iCal de Google Calendar: Calendar sin navegador. */
  async function connectCalendar(user: UserRow, ws: Workspace, address: string) {
    const r = await cli(ws, ["calendar", "connect"], { timeoutMs: 60_000, env: { [ICAL_INPUT_ENV]: address.trim() } });
    invalidate(user, "google");
    return r;
  }

  async function disconnectCalendar(user: UserRow, ws: Workspace) {
    const r = await cli(ws, ["calendar", "disconnect"], { timeoutMs: 60_000 });
    forget(user, "google");
    return r;
  }

  async function logout(user: UserRow, ws: Workspace, which: "google" | "ripor" | "chat") {
    const r = which === "chat" ? await cli(ws, ["chat", "disconnect"], { timeoutMs: 60_000 }) : await serializedFor(user.id, () => cli(ws, [which, "logout"], { timeoutMs: 120_000 }));
    if (which === "google") forget(user, "google", "ripor", "chat");
    else forget(user, which);
    return r;
  }

  async function disconnectAzure(user: UserRow, ws: Workspace, organizationUrl: string) {
    const r = await cli(ws, ["azure", "logout", "--org", organizationUrl.trim().replace(/\/$/, "")], { timeoutMs: 60_000 });
    forget(user, "azure", "dev");
    return r;
  }

  /** Cambia la organización principal sin tocar el token: la organización ya está conectada. */
  async function setAzurePrimary(user: UserRow, ws: Workspace, organizationUrl: string) {
    const r = await cli(ws, ["azure", "use", "--org", organizationUrl.trim().replace(/\/$/, "")], { timeoutMs: 60_000 });
    forget(user, "azure", "dev");
    return r;
  }

  /** Reuniones de un día o, con `weeks`, cada título de las últimas semanas con cuántas veces aparece. */
  async function meetings(ws: Workspace, q: { date?: string; weeks?: number }): Promise<{ items: MeetingItem[]; error?: string }> {
    const r = await cli(ws, ["calendar", "meetings", ...(q.date ? ["--date", q.date] : []), ...(q.weeks ? ["--weeks", String(q.weeks)] : [])], { timeoutMs: 180_000 });
    if (!r.ok || !r.json) return { items: [], error: cliError(r.text) };
    const j = r.json as { eventos?: Array<{ titulo: string; veces: number; estado: string }>; sinConfirmar?: unknown; confirmadas?: unknown; ignoradas?: unknown };
    if (j.eventos) {
      return { items: j.eventos.map((e) => ({ title: e.titulo, times: e.veces, status: e.estado === "confirmada" ? ("confirmed" as const) : e.estado === "ignorada" ? ("ignored" as const) : ("pending" as const) })) };
    }
    const titles = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : String((x as { titulo?: string }).titulo ?? ""))).filter(Boolean) : []);
    return {
      items: [
        ...titles(j.sinConfirmar).map((title) => ({ title, status: "pending" as const })),
        ...titles(j.confirmadas).map((title) => ({ title, status: "confirmed" as const })),
        ...titles(j.ignoradas).map((title) => ({ title, status: "ignored" as const })),
      ],
    };
  }

  async function classifyMeeting(ws: Workspace, title: string, action: "confirm" | "ignore") {
    // Solo anota la decisión en su archivo: no hace fila detrás de procesos largos.
    return cli(ws, ["calendar", action, "--title", title], { timeoutMs: 60_000, quick: true });
  }

  async function devRepos(ws: Workspace) {
    return cli(ws, ["dev", "repos"], { timeoutMs: 60_000 });
  }

  /** Busca con el token de Azure los repos donde la persona subió cambios y los vincula. */
  async function devAzureFind(user: UserRow, ws: Workspace) {
    const r = await cli(ws, ["dev", "azure"], { timeoutMs: 180_000 });
    invalidate(user, "dev");
    return r;
  }

  /** Todos los repos que su token ve, para vincular otro a mano. */
  async function devAzureAll(ws: Workspace) {
    return cli(ws, ["dev", "azure", "--all"], { timeoutMs: 120_000 });
  }

  async function devAdd(user: UserRow, ws: Workspace, repo: string) {
    const r = await cli(ws, ["dev", "add", "--repo", repo], { timeoutMs: 120_000 });
    invalidate(user, "dev");
    return r;
  }

  async function devRemove(user: UserRow, ws: Workspace, name: string) {
    const r = await cli(ws, ["dev", "remove", "--repo", name], { timeoutMs: 60_000 });
    invalidate(user, "dev");
    return r;
  }

  /** Qué repos no cuentan como evidencia (de Azure o de GitHub): sin cambio, la regla actual. */
  async function devEvidence(user: UserRow, ws: Workspace, change?: { exclude?: string; include?: string; all?: boolean }) {
    const args = ["dev", "evidence", ...(change?.exclude ? [`--exclude=${change.exclude}`] : []), ...(change?.include ? [`--include=${change.include}`] : []), ...(change?.all ? ["--all"] : [])];
    const r = await cli(ws, args, { timeoutMs: 60_000 });
    if (change) invalidate(user, "dev", "github");
    return r;
  }

  /** Quita todos los repositorios vinculados (en Azure no se toca nada). */
  async function devDisconnect(user: UserRow, ws: Workspace) {
    const r = await cli(ws, ["dev", "remove", "--all"], { timeoutMs: 60_000 });
    forget(user, "dev");
    return r;
  }

  // ---- GitHub: «Conectar con GitHub» con código (la aplicación del área) o, como alterna, un token. Solo lectura.
  const ghUrl = (url?: string) => (url?.trim() ? ["--url", url.trim().replace(/\/$/, "")] : []);

  async function connectGitHubToken(user: UserRow, ws: Workspace, input: { token: string; url?: string }) {
    const r = await cli(ws, ["github", "connect", "--token", ...ghUrl(input.url)], { timeoutMs: 60_000, env: { [GITHUB_TOKEN_INPUT_ENV]: input.token.trim() } });
    invalidate(user, "github");
    return r;
  }
  /** Empieza: el código corto y el enlace. El código de sondeo queda cifrado en la bóveda de la persona. */
  const githubDeviceStart = (ws: Workspace, input: { url?: string }, clientId: string) => cli(ws, ["github", "device", ...ghUrl(input.url)], { timeoutMs: 60_000, env: { [GITHUB_CLIENT_ID_ENV]: clientId } });
  async function githubDeviceCheck(user: UserRow, ws: Workspace, url: string | undefined, clientId: string) {
    const r = await cli(ws, ["github", "device", "--check", ...ghUrl(url)], { timeoutMs: 60_000, env: { [GITHUB_CLIENT_ID_ENV]: clientId } });
    if ((r.json as { estado?: string } | null)?.estado === "conectado") invalidate(user, "github");
    return r;
  }
  async function disconnectGitHub(user: UserRow, ws: Workspace, login: string, host: string) {
    const r = await cli(ws, ["github", "disconnect", "--account", login, "--url", `https://${host}`], { timeoutMs: 60_000 });
    forget(user, "github");
    return r;
  }
  const githubEmails = (ws: Workspace) => cli(ws, ["github", "emails"], { timeoutMs: 60_000 });
  async function githubEmail(user: UserRow, ws: Workspace, input: { login: string; host: string; add?: string; remove?: string }) {
    const r = await cli(ws, ["github", "emails", "--account", input.login, "--url", `https://${input.host}`, ...(input.add ? ["--add", input.add] : []), ...(input.remove ? ["--remove", input.remove] : [])], { timeoutMs: 60_000 });
    invalidate(user, "github");
    return r;
  }

  /** Perfiles guardándose: si la persona reintenta mientras tanto, espera el mismo guardado en vez de lanzar otro. */
  const saving = new Map<string, Promise<CliResult>>();

  /**
   * Guarda el perfil sin depender de nada que pueda quedarse esperando: no hace fila detrás de otros procesos, Azure tiene un
   * tiempo corto para responder (si no, se guarda igual y se comprueba al usarlo; ver wizard.ts) y el vencimiento del token se lee
   * del correo después, por detrás y en la cola de la persona.
   */
  function saveProfile(user: UserRow, ws: Workspace, form: ProfileForm): Promise<CliResult> {
    const now = saving.get(user.id);
    if (now) return now;
    const p = withTempJson(ws, onboardingAnswers(form), (file) => cli(ws, ["onboarding", "--answers", file], { timeoutMs: PROFILE_TIMEOUT_MS, quick: true })).then((r) => {
      invalidate(user, "azure");
      if (r.ok) void serializedFor(user.id, () => cli(ws, ["azure", "expires", "--from-mail"], { timeoutMs: 120_000 })).then((x) => x.ok && invalidate(user, "azure"), () => undefined);
      return r;
    });
    saving.set(user.id, p);
    void p.finally(() => saving.delete(user.id)).catch(() => undefined);
    return p;
  }

  return { settled, status, one, lines, notices, invalidate, forget, connectGitHubToken, githubDeviceStart, githubDeviceCheck, disconnectGitHub, githubEmails, githubEmail, connectAzure, disconnectAzure, setAzurePrimary, login, logout, connectRipor, connectCalendar, disconnectCalendar, meetings, classifyMeeting, devRepos, devAzureFind, devAzureAll, devAdd, devRemove, devEvidence, devDisconnect, saveProfile };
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
    ...(form.timeZone ? { deviceTimeZone: form.timeZone } : {}),
    confirmDeviceTimeZone: true,
  };
}

export type Connectors = ReturnType<typeof createConnectors>;
