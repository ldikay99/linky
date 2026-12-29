/**
 * Cliente de la API: mismo origen, cookie de sesión (httpOnly) y encabezado CSRF en cada escritura.
 * Si la sesión venció o cambió el token CSRF, se renueva una vez y se reintenta (la persona no ve nada).
 */
import type { AiAddInput, AiAdminView, AiBalance, AiConnectInput, AiSettings, AiUsageReport } from "../../shared/ai";
import type { Topes, UsoAdmin, UsoPropio } from "../../shared/uso";
import type { HoursPerson, TeamHours } from "../../shared/hours";
import type { ReviewSettings, TeamReviewView } from "../../shared/review";
import type { AreaChatView } from "../../shared/areaChat";
import type { AzureApplied, AzureBoard, AzureDetail, AzurePlace, AzureProjects, AzureProposal, HuPermissionChange, HuPermissionView, LeaderRequests, TeamTag, GitHubDeviceCheck, GitHubDeviceStart } from "../../shared/protocol";
import type { GridHit, PageInfo } from "../../shared/fileView";
import type { Automation, AutomationDraft, AutomationPreview, AutomationRun, AutomationTemplate, AutomationsView, TemplatesView, NoticesView, PeopleConversation, PeopleMessage, PeopleView } from "../../shared/work";
import type { AssignableRole, PermissionMode } from "../../shared/roles";
import type { BridgeSetup, BridgeStatus, BrowserLap, SheetLimit, SheetPreview, SheetView, SheetsView } from "../../shared/puente";
import { MSG } from "../../shared/messages";
import type { PlanFormatInput, PlanSuggestion, PlanTabAction } from "../../shared/plan";
import type { AdminReminder, IncorporationReport, AdminUser, ReminderView, AuditEntry, PlatformHealth, SecretAccessEntry, Attachment, Conversation, ConversationSummary, Connector, ConnectorId, ConnectorsResponse, FilePreview, FileVersion, MeetingList, AzureProfile, AzureProfilePatch, RiporDefaults, SessionInfo, StreamEvent, ApprovalPart, EvidenceEdit, LoginAttemptEntry } from "../../shared/protocol";

let csrf = "";
export const setCsrf = (v: string) => {
  csrf = v;
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    /** Segundos que el servidor pide esperar antes de repetir (429 y 503). */
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

/** Evento que avisa a la app que hay que iniciar sesión (modo multi: la sesión venció o se cerró). */
export const LOGIN_EVENT = "linky:login";

type ErrorBody = { error?: string; code?: string };

const isRenewable = (status: number, body: ErrorBody) => status === 401 || (status === 403 && body.code === "csrf");

let renewing: Promise<void> | null = null;
/** Pide la sesión de nuevo (en el equipo de la persona se crea sola) y actualiza el CSRF. */
function renewSession(): Promise<void> {
  renewing ??= fetch("/api/session", { credentials: "same-origin" })
    .then(async (r) => {
      if (!r.ok) {
        const body = (await r.json().catch(() => ({}))) as ErrorBody;
        if (body.code === "login") window.dispatchEvent(new Event(LOGIN_EVENT));
        throw new ApiError(body.error ?? MSG.session, r.status, body.code);
      }
      setCsrf(((await r.json()) as SessionInfo).csrf);
    })
    .finally(() => {
      renewing = null;
    });
  return renewing;
}

async function send(method: string, url: string, init: RequestInit, retried = false): Promise<Response> {
  const headers = { ...(init.headers as Record<string, string>), ...(method !== "GET" ? { "X-Linky-CSRF": csrf } : {}) };
  let res: Response;
  try {
    res = await fetch(url, { ...init, method, headers, credentials: "same-origin" });
  } catch (e) {
    // Pasó el tiempo que se le dio: nunca se queda esperando para siempre (un proxy o un túnel que no cierra la conexión).
    if ((e as Error).name === "TimeoutError") throw new ApiError(MSG.slowAnswer, 0, "timeout");
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(MSG.network, 0);
  }
  if (!res.ok && !retried) {
    const body = (await res.clone().json().catch(() => ({}))) as ErrorBody;
    if (isRenewable(res.status, body) && url !== "/api/session") {
      await renewSession();
      return send(method, url, init, true);
    }
  }
  return res;
}

/** `signal`: quién cancela, o un número de milisegundos como tiempo máximo de la respuesta. */
async function request<T>(method: string, url: string, body?: unknown, signal?: AbortSignal | number): Promise<T> {
  const res = await send(method, url, {
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: typeof signal === "number" ? AbortSignal.timeout(signal) : signal,
  });
  const data = (await res.json().catch(() => ({}))) as T & ErrorBody;
  // Un 502, 503 o 504 sin cuerpo de Linky lo puso el proxy: Linky no alcanzó a responder.
  if (!res.ok) throw new ApiError(data.error ?? (res.status >= 502 && res.status <= 504 ? MSG.unavailable : MSG.internal), res.status, data.code);
  return data;
}

/** Lecturas largas de los conectores: un poco más que el límite del servidor (server/linky/profile.ts), que siempre responde antes. */
export const CONNECTOR_WAIT_MS = { azureProfile: 120_000, riporRead: 150_000, save: 90_000, meetings: 210_000 } as const;

export type MemoryFact = { id: string; text: string; createdAt: number; /** Quiere cambiar quién es Linky o sus reglas: no se usa. */ ignorado?: boolean };

/** Rutas de acceso: un 401 aquí es la respuesta (credenciales), no una sesión vencida que renovar. */
async function authRequest<T>(url: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Linky-CSRF": csrf }, body: JSON.stringify(body), credentials: "same-origin" });
  } catch {
    throw new ApiError(MSG.network, 0);
  }
  const data = (await res.json().catch(() => ({}))) as T & ErrorBody & { csrf?: string };
  if (!res.ok) throw new ApiError(data.error ?? MSG.internal, res.status, data.code);
  if (data.csrf) setCsrf(data.csrf);
  return data;
}

/** Parámetros del informe de horas: sprint por nombre (vacío = el actual) y `force` para leer de nuevo. */
/** Parámetros con valor, ya codificados. */
const query = (p: Record<string, string | undefined>) => {
  const q = new URLSearchParams(Object.entries(p).filter((e): e is [string, string] => Boolean(e[1]))).toString();
  return q && `?${q}`;
};
const hoursQuery = (sprint: string, force: boolean) => {
  const q = new URLSearchParams();
  if (sprint) q.set("sprint", sprint);
  if (force) q.set("force", "1");
  return q.size ? `?${q}` : "";
};

/** Cuenta nueva: la crea el admin con una contraseña inicial que la persona cambia al entrar. */
/** Qué repos cuentan como evidencia (dev evidence). */
export type EvidenceRules = { noUsarComoEvidencia: string[]; soloEstosComoEvidencia: string[]; nota: string };
export type NewPerson = { name: string; email: string; role: AssignableRole; password: string };
export type PersonPatch = { name?: string; email?: string; role?: AssignableRole; disabled?: boolean; azureAccount?: string | null };

export const api = {
  signIn: (email: string, password: string) => authRequest<{ ok: true }>("/api/auth/login", { email, password }),
  changePassword: (current: string, next: string) => authRequest<{ ok: true }>("/api/auth/password", { current, next }),
  logout: () => request<{ ok: true }>("POST", "/api/auth/logout", {}),
  logoutAll: () => request<{ ok: true; closed: number }>("POST", "/api/auth/logout-all", {}),

  people: () => request<AdminUser[]>("GET", "/api/admin/users"),
  addPerson: (person: NewPerson) => request<AdminUser>("POST", "/api/admin/users", person),
  updatePerson: (id: string, patch: PersonPatch) => request<AdminUser>("PATCH", `/api/admin/users/${id}`, patch),
  unlockPerson: (id: string) => request<AdminUser>("POST", `/api/admin/users/${id}/unlock`, {}),
  resetPassword: (id: string, password: string) => request<AdminUser>("POST", `/api/admin/users/${id}/password`, { password }),
  audit: () => request<AuditEntry[]>("GET", "/api/admin/audit"),
  logins: () => request<LoginAttemptEntry[]>("GET", "/api/admin/logins"),
  secretAccess: () => request<SecretAccessEntry[]>("GET", "/api/admin/secret-access"),
  incorporation: (force = false) => request<IncorporationReport>("GET", `/api/admin/incorporacion${force ? "?force=1" : ""}`),
  adminReminders: () => request<AdminReminder[]>("GET", "/api/admin/reminders"),
  platform: () => request<PlatformHealth>("GET", "/api/admin/platform"),
  // Proveedores de IA (solo admin): la llave viaja una vez al guardarla y nunca vuelve.
  aiAdmin: () => request<AiAdminView>("GET", "/api/admin/ai"),
  aiAdd: (input: AiAddInput) => request<{ ok: true; message: string; id: string; view: AiAdminView }>("POST", "/api/admin/ai/connections", input),
  aiEdit: (id: string, input: AiConnectInput) => request<{ ok: true; message: string; view: AiAdminView }>("PATCH", `/api/admin/ai/connections/${id}`, input),
  aiTest: (id: string) => request<{ ok: boolean; message: string; view: AiAdminView }>("POST", `/api/admin/ai/connections/${id}/test`, {}),
  aiMain: (id: string) => request<{ ok: true; message: string; view: AiAdminView }>("POST", `/api/admin/ai/connections/${id}/main`, {}),
  aiRemove: (id: string) => request<{ ok: true; view: AiAdminView }>("DELETE", `/api/admin/ai/connections/${id}`),
  aiSettings: (s: AiSettings) => request<{ ok: true; message: string; view: AiAdminView }>("PATCH", "/api/admin/ai/settings", s),
  aiBalance: () => request<AiBalance[]>("GET", "/api/admin/ai/balance"),
  aiUsage: (days: number) => request<AiUsageReport>("GET", `/api/admin/ai/usage?days=${days}`),
  uso: () => request<UsoAdmin>("GET", "/api/admin/uso"),
  usoTopes: (t: Topes) => request<UsoAdmin>("PUT", "/api/admin/uso/topes", t),
  miUso: () => request<UsoPropio>("GET", "/api/me/uso"),
  runBackup: () => request<{ ok: true }>("POST", "/api/admin/backups/run", {}),
  testBackup: () => request<{ ok: true }>("POST", "/api/admin/backups/test", {}),

  session: () => request<SessionInfo>("GET", "/api/session"),
  setPermissionMode: (mode: PermissionMode) => request<{ ok: true; mode: PermissionMode }>("PATCH", "/api/me/permissions", { mode }),
  deleteDataStatus: () => request<{ uncertain: number }>("GET", "/api/me/data"),
  deleteMyData: () => request<{ ok: true; conversations: number; memories: number; files: number; space: "space" | "scratch" }>("DELETE", "/api/me/data"),

  conversations: () => request<ConversationSummary[]>("GET", "/api/conversations"),
  conversation: (id: string) => request<Conversation>("GET", `/api/conversations/${id}`),
  stopChat: (id: string) => request<{ ok: true; stopped: boolean }>("POST", `/api/conversations/${id}/stop`, {}),
  workingChats: () => request<{ ids: string[] }>("GET", "/api/chat/working"),
  rename: (id: string, title: string) => request<{ ok: true }>("PATCH", `/api/conversations/${id}`, { title }),
  remove: (id: string) => request<{ ok: true }>("DELETE", `/api/conversations/${id}`),

  connectors: (force = false) => request<ConnectorsResponse>("GET", `/api/connectors${force ? "?force=1" : ""}`),
  connector: (id: ConnectorId, force = false) => request<Connector>("GET", `/api/connectors/${id}${force ? "?force=1" : ""}`),
  connectorNotices: () => request<{ problems: string[]; checkedAt: number }>("GET", "/api/connectors/avisos"),
  azureOrgDefault: () => request<{ organizationUrl: string | null }>("GET", "/api/connectors/azure/org"),
  connectAzure: (organizationUrl: string, pat: string, primary: boolean) => request<{ ok: true; user: string | null }>("POST", "/api/connectors/azure", { organizationUrl, pat, primary }),
  setAzurePrimary: (organizationUrl: string) => request<{ ok: true }>("POST", "/api/connectors/azure/primary", { organizationUrl }),
  disconnectAzure: (organizationUrl: string) => request<{ ok: true }>("POST", "/api/connectors/azure/disconnect", { organizationUrl }),
  login: (which: "google" | "ripor" | "chat") => request<{ ok: true }>("POST", `/api/connectors/${which}/login`, {}),
  logoutConnector: (which: "google" | "ripor" | "chat") => request<{ ok: true }>("POST", `/api/connectors/${which}/logout`, {}),
  /** `extra`: para una cuenta adicional de solo lectura. */
  googleStart: (extra = false) => request<{ url: string }>("POST", "/api/connectors/google/oauth/start", extra ? { extra } : {}),
  googleFinish: (code: string, state: string) => request<{ ok: true; account: string; extra?: true }>("POST", "/api/connectors/google/oauth/finish", { code, state }),
  googleDisconnect: () => request<{ ok: true }>("POST", "/api/connectors/google/oauth/disconnect", {}),
  loginGoogleExtra: (email: string) => request<{ ok: true }>("POST", "/api/connectors/google/extra/login", { email }),
  connectExtraCalendar: (address: string) => request<{ ok: true; account: string }>("POST", "/api/connectors/google/extra/calendar", { address }),
  disconnectGoogleExtra: (email: string) => request<{ ok: true }>("POST", "/api/connectors/google/extra/disconnect", { email }),
  bridgeStart: () => request<{ url: string }>("POST", "/api/connectors/google/puente/start", {}),
  bridgeStatus: () => request<BridgeStatus>("GET", "/api/connectors/google/puente"),
  bridgeJoin: (body: { codigo: string; correo: string; version: number }) => request<{ cuenta: string }>("POST", "/api/connectors/google/puente/join", body),
  bridgeLap: (body: { correo: string; version: number; entregas: unknown[] }) => request<BrowserLap>("POST", "/api/connectors/google/puente/lap", body),
  bridgeDisconnect: () => request<{ ok: true }>("POST", "/api/connectors/google/puente/disconnect", {}),
  videoLimit: () => request<{ seconds: number }>("GET", "/api/files/video-limit"),
  bridgeSetup: () => request<BridgeSetup>("GET", "/api/admin/google/bridge"),
  saveBridge: (url: string) => request<{ ok: true }>("PUT", "/api/admin/google/bridge", { url }),
  sheets: () => request<SheetsView>("GET", "/api/sheets"),
  linkSheet: (enlace: string) => request<SheetView>("POST", "/api/sheets", { enlace }),
  unlinkSheet: (id: string) => request<{ ok: true }>("DELETE", `/api/sheets/${id}`),
  shareSheet: (id: string, body: { personas: Array<{ persona: string; gid: number; encabezado: number; limite: SheetLimit }> }) => request<SheetsView>("PUT", `/api/sheets/${id}/shares`, body),
  suggestPlan: (id: string, gid: number) => request<PlanSuggestion>("GET", `/api/sheets/${id}/plan/sugerido?gid=${gid}`),
  savePlan: (id: string, formato: PlanFormatInput) => request<SheetView>("PUT", `/api/sheets/${id}/plan`, { formato }),
  removePlan: (id: string) => request<SheetView>("DELETE", `/api/sheets/${id}/plan`),
  planTab: (id: string, body: PlanTabAction) => request<SheetView>("POST", `/api/sheets/${id}/plan/pestanas`, body),
  undoSheetChange: (id: string) => request<SheetPreview>("POST", `/api/sheets/changes/${id}/undo`, {}),
  applySheetChange: (id: string, snapshot: string) => request<{ ok: true }>("POST", `/api/sheets/changes/${id}/apply`, { snapshot }),
  confirmSheetChange: (id: string, quedo: boolean) => request<{ ok: true }>("POST", `/api/sheets/changes/${id}/confirm`, { quedo }),
  chatSpace: () => request<{ espacio: { nombre: string; propio: boolean; equipo: boolean } | null; puedeCompartir: boolean }>("GET", "/api/connectors/chat/space"),
  setChatSpace: (body: { enlace: string; nombre: string; equipo: boolean }) => request<{ ok: true }>("PUT", "/api/connectors/chat/space", body),
  removeChatSpace: () => request<{ ok: true }>("DELETE", "/api/connectors/chat/space"),
  areaChat: () => request<AreaChatView>("GET", "/api/connectors/chat/area"),
  setAreaChat: (body: { enlace: string; nombre: string }) => request<AreaChatView>("PUT", "/api/connectors/chat/area", body),
  testAreaChat: () => request<{ ok: boolean; correo: string | null; mensajes: number; problema: string | null }>("POST", "/api/connectors/chat/area/test"),
  loginAreaChat: () => request<AreaChatView>("POST", "/api/connectors/chat/area/login"),
  removeAreaChat: () => request<AreaChatView>("DELETE", "/api/connectors/chat/area"),
  setAreaChatClient: (body: { id: string; secreto: string }) => request<AreaChatView>("PUT", "/api/connectors/chat/area/cliente", body),
  removeAreaChatClient: () => request<AreaChatView>("DELETE", "/api/connectors/chat/area/cliente"),
  areaChatStart: () => request<{ url: string }>("POST", "/api/connectors/chat/area/oauth/start"),
  areaChatFinish: (code: string, state: string) => request<{ correo: string | null }>("POST", "/api/connectors/chat/area/oauth/finish", { code, state }),
  areaChatSpaces: () => request<{ espacios: Array<{ name: string; nombre: string }> }>("GET", "/api/connectors/chat/area/espacios"),
  riporButton: () => request<{ boton: string; minutos: number; desde: number }>("POST", "/api/connectors/ripor/button", {}),
  riporButtonUsed: (desde: number) => request<{ conectado: boolean }>("GET", `/api/connectors/ripor/button?desde=${desde}`),
  connectRipor: (session: string) => request<{ ok: true }>("POST", "/api/connectors/ripor/session", { session }),
  connectCalendar: (address: string) => request<{ ok: true }>("POST", "/api/connectors/calendar", { address }),
  disconnectCalendar: () => request<{ ok: true }>("POST", "/api/connectors/calendar/disconnect", {}),
  devRepos: () => request<{ ok: boolean; data: unknown }>("GET", "/api/connectors/dev/repos"),
  devAzureFind: () => request<{ ok: true; data: unknown }>("POST", "/api/connectors/dev/azure"),
  devAzureAll: () => request<{ ok: true; data: unknown }>("GET", "/api/connectors/dev/azure/all"),
  devAdd: (repo: string) => request<{ ok: true; data: unknown }>("POST", "/api/connectors/dev/add", { repo }),
  connectGitHub: (token: string, url?: string) => request<{ ok: true; account: string | null }>("POST", "/api/connectors/github", { token, ...(url ? { url } : {}) }),
  githubDevice: (url?: string) => request<GitHubDeviceStart>("POST", "/api/connectors/github/device", url ? { url } : {}),
  githubDeviceCheck: (url?: string) => request<GitHubDeviceCheck>("POST", "/api/connectors/github/device/check", url ? { url } : {}),
  disconnectGitHub: (login: string, host: string) => request<{ ok: true }>("POST", "/api/connectors/github/disconnect", { login, host }),
  githubEmails: () => request<{ accounts: Array<{ login: string; host: string; emails: string[]; extra: string[] }> }>("GET", "/api/connectors/github/emails"),
  githubEmail: (input: { login: string; host: string; add?: string; remove?: string }) => request<{ ok: true }>("POST", "/api/connectors/github/emails", input),
  devDisconnect: () => request<{ ok: true }>("POST", "/api/connectors/dev/disconnect", {}),
  devRemove: (repo: string) => request<{ ok: true }>("POST", "/api/connectors/dev/remove", { repo }),
  devEvidence: () => request<{ ok: true; data: EvidenceRules | null }>("GET", "/api/connectors/dev/evidence"),
  setDevEvidence: (change: { exclude: string } | { include: string } | { all: true }) => request<{ ok: true; data: EvidenceRules | null }>("POST", "/api/connectors/dev/evidence", change),

  azureProfile: () => request<AzureProfile>("GET", "/api/connectors/azure/profile", undefined, CONNECTOR_WAIT_MS.azureProfile),
  saveAzureProfile: (patch: AzureProfilePatch) => request<AzureProfile>("PUT", "/api/connectors/azure/profile", patch, CONNECTOR_WAIT_MS.save),
  riporSetup: () => request<RiporDefaults>("GET", "/api/connectors/ripor/setup", undefined, CONNECTOR_WAIT_MS.riporRead),
  saveRiporSetup: (s: { project: string; task: string; transport: string }) => request<{ ok: true }>("POST", "/api/connectors/ripor/setup", s, CONNECTOR_WAIT_MS.save),
  meetings: (weeks: number) => request<MeetingList>("GET", `/api/connectors/google/meetings?weeks=${weeks}`, undefined, CONNECTOR_WAIT_MS.meetings),
  classifyMeeting: (title: string, action: "confirm" | "ignore") => request<{ ok: true }>("POST", "/api/connectors/google/meetings", { title, action }, CONNECTOR_WAIT_MS.save),

  memory: () => request<{ facts: MemoryFact[]; chunks: number; semantic: boolean }>("GET", "/api/memory"),
  addMemory: (text: string) => request<{ ok: true; id: string; duplicate: boolean }>("POST", "/api/memory", { text }),
  deleteMemory: (id: string) => request<{ ok: true }>("DELETE", `/api/memory/${id}`),
  clearMemory: () => request<{ ok: true; deleted: number }>("DELETE", "/api/memory"),

  myHours: (sprint = "", force = false) => request<HoursPerson>("GET", `/api/reports/hours${hoursQuery(sprint, force)}`),
  teamHours: (sprint = "", force = false) => request<TeamHours>("GET", `/api/admin/reports/hours${hoursQuery(sprint, force)}`),
  squadHours: (sprint = "", force = false) => request<TeamHours>("GET", `/api/team/reports/hours${hoursQuery(sprint, force)}`),
  azureProjects: () => request<AzureProjects>("GET", "/api/azure/projects"),
  /** «Puedo crear HU»: dónde está activo (y, para líder y admin, el de su equipo). */
  huPermission: () => request<HuPermissionView>("GET", "/api/azure/hu-permission"),
  /** Lo comprueba en Azure sin crear nada y lo activa si Azure lo permite; con `quitar`, lo desactiva. */
  setHuPermission: (b: { org?: string; proyecto?: string; quitar?: boolean }) => request<HuPermissionChange>("POST", "/api/azure/hu-permission", b),
  setTeamHuPermission: (id: string, b: { org?: string; proyecto?: string; quitar?: boolean }) => request<HuPermissionChange>("POST", `/api/team/hu-permission/${encodeURIComponent(id)}`, b),
  azureBoard: (sprint: string, place?: AzurePlace) => request<AzureBoard>("GET", `/api/azure/board${query({ sprint, ...place })}`),
  azureItem: (id: number, place?: AzurePlace) => request<AzureDetail>("GET", `/api/azure/items/${id}${query({ ...place })}`),
  azurePropose: (acciones: Array<Record<string, unknown>>, place?: AzurePlace) => request<AzureProposal>("POST", "/api/azure/changes", { acciones, ...place }),
  azureApply: (snapshot: string) => request<AzureApplied>("POST", "/api/azure/changes/apply", { snapshot }),
  requests: () => request<LeaderRequests>("GET", "/api/requests"),
  sendRequest: (texto: string, items: number[]) => request<{ id: string; lider: string }>("POST", "/api/requests", { texto, items }),
  settleRequest: (id: string, estado: "hecha" | "rechazada" | "retirada", respuesta?: string) => request<LeaderRequests>("POST", `/api/requests/${id}`, { estado, respuesta }),
  peopleThreads: () => request<PeopleView>("GET", "/api/people"),
  peopleMessages: (id: string, before?: number) => request<PeopleConversation>("GET", `/api/people/${id}/messages${before ? `?before=${before}` : ""}`),
  /** `solicitud`: va al líder como algo por resolver, con su estado. */
  sendMessage: (id: string, texto: string, items: number[] = [], solicitud = false) => request<PeopleMessage>("POST", `/api/people/${id}/messages`, { texto, items, solicitud }),
  readMessages: (id: string) => request<{ ok: true }>("POST", `/api/people/${id}/read`, {}),
  automations: () => request<AutomationsView>("GET", "/api/automations"),
  createAutomation: (a: AutomationDraft) => request<Automation>("POST", "/api/automations", a),
  updateAutomation: (id: string, a: AutomationDraft) => request<Automation>("PUT", `/api/automations/${id}`, a),
  toggleAutomation: (id: string, activa: boolean) => request<Automation>("POST", `/api/automations/${id}/active`, { activa }),
  deleteAutomation: (id: string) => request<{ ok: true }>("DELETE", `/api/automations/${id}`),
  /** La corre ahora mismo; el resultado llega como aviso y en su historial. */
  runAutomation: (id: string) => request<AutomationRun>("POST", `/api/automations/${id}/run`, {}),
  automationRuns: (id: string) => request<AutomationRun[]>("GET", `/api/automations/${id}/runs`),
  automationTemplates: () => request<TemplatesView>("GET", "/api/automation-templates"),
  createTemplate: (t: { titulo: string; texto: string; icono: AutomationTemplate["icono"]; draft: AutomationDraft }) => request<AutomationTemplate>("POST", "/api/automation-templates", t),
  templateFrom: (automatizacion: string) => request<AutomationTemplate>("POST", "/api/automation-templates", { automatizacion }),
  updateTemplate: (id: string, t: { titulo: string; texto: string; icono: AutomationTemplate["icono"]; draft: AutomationDraft }) => request<AutomationTemplate>("PUT", `/api/automation-templates/${encodeURIComponent(id)}`, t),
  deleteTemplate: (id: string) => request<{ ok: true }>("DELETE", `/api/automation-templates/${encodeURIComponent(id)}`),
  shareTemplate: (id: string, compartir: boolean) => request<AutomationTemplate>("POST", `/api/automation-templates/${encodeURIComponent(id)}/share`, { compartir }),
  previewAutomation: (d: AutomationDraft) => request<AutomationPreview>("POST", "/api/automations/preview", d),
  useTemplate: (id: string, extra: { dia?: string; hora?: string; carpeta?: string; hoja?: string; draft?: AutomationDraft } = {}) => request<Automation>("POST", `/api/automation-templates/${encodeURIComponent(id)}/use`, extra),
  decideRun: (runId: string, decision: "aplicar" | "descartar") => request<AutomationRun>("POST", `/api/automations/runs/${runId}`, { decision }),
  notices: () => request<NoticesView>("GET", "/api/notices"),
  readNotices: (ids?: string[]) => request<NoticesView>("POST", "/api/notices/read", ids ? { ids } : {}),
  testNotice: () => request<{ ok: true }>("POST", "/api/notices/test", {}),
  chooseLeader: (lider: string | null) => request<{ lider: string | null }>("PUT", "/api/me/leader", { lider }),
  confirmTeam: (id: string, esDeMiEquipo: boolean) => request<{ ok: true }>("PUT", `/api/me/team/${id}`, { esDeMiEquipo }),
  teamTags: () => request<{ etiquetas: TeamTag[] }>("GET", "/api/team/tags"),
  teamReview: (force = false) => request<TeamReviewView>("GET", `/api/team/review${force ? "?force=1" : ""}`),
  reviewSettings: () => request<{ ajustes: ReviewSettings; etiquetas: string[] }>("GET", "/api/admin/review/settings"),
  saveReviewSettings: (s: ReviewSettings) => request<{ ajustes: ReviewSettings; etiquetas: string[] }>("PUT", "/api/admin/review/settings", s),
  teamHoursCsvUrl: (sprint = "") => `/api/admin/reports/hours.csv${hoursQuery(sprint, false)}`,
  reminders: () => request<ReminderView>("GET", "/api/reminders"),
  setReminderSettings: (patch: { enabled?: boolean; hour?: string }) => request<ReminderView>("PATCH", "/api/reminders/settings", patch),
  checkReminders: () => request<ReminderView>("POST", "/api/reminders/check", {}),

  /** Lo que se sabe de un HTML, y la dirección de su marco aislado. */
  filePage: (id: string, signal?: AbortSignal) => request<PageInfo>("GET", `/api/files/${id}/page`, undefined, signal),
  filePageUrl: (id: string, light = false) => `/api/files/${id}/page/marco${light ? "?ligera=1" : ""}`,
  versions: (id: string) => request<{ versions: FileVersion[] }>("GET", `/api/files/${id}/versions`),
  /** Una parte de la vista fiel (ver shared/fileView.ts) y las imágenes de adentro del archivo. */
  viewPart: <T>(id: string, part: string, signal?: AbortSignal) => request<T>("GET", `/api/files/${id}/view/${part}`, undefined, signal),
  viewMedia: async (id: string, key: string, signal?: AbortSignal) => {
    const r = await send("GET", `/api/files/${id}/view/${key}`, { signal });
    if (!r.ok) throw new ApiError(MSG.fileNotFound, r.status);
    return r.blob();
  },
  viewFind: (id: string, q: string, signal?: AbortSignal) => request<{ hits: GridHit[]; more: boolean }>("GET", `/api/files/${id}/find${query({ q })}`, undefined, signal),
  preview: (id: string) => request<FilePreview>("GET", `/api/files/${id}/preview`),
  /** Una foto de evidencia en la tarjeta de permiso de una Task: pasarla a otra, quitarla o agregarla. Devuelve las tarjetas que cambiaron. */
  editEvidence: (approvalId: string, change: EvidenceEdit) => request<{ parts: ApprovalPart[] }>("POST", `/api/approvals/${approvalId}/evidence`, change),
  fileUrl: (id: string, download = false) => `/api/files/${id}${download ? "?download=1" : ""}`,
  /** El mismo documento en otro formato, solo para descargar. */
  fileAs: (id: string, format: string) => `/api/files/${id}/as/${format}`,
};

const STALL_MS = 20_000;

/**
 * Sube un archivo con progreso (fetch todavía no expone el progreso de subida).
 * Si deja de avanzar 20 s se corta (código "stalled") para reintentar, en vez de quedar colgada.
 */
export function uploadFile(file: File, onProgress: (ratio: number) => void, signal?: AbortSignal, retried = false): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let last = Date.now();
    const watchdog = window.setInterval(() => {
      if (Date.now() - last > STALL_MS) {
        window.clearInterval(watchdog);
        xhr.abort();
        reject(Object.assign(new ApiError(MSG.uploadStalled, 0), { code: "stalled" }));
      }
    }, 2_000);
    const done = () => window.clearInterval(watchdog);
    xhr.open("POST", "/api/files");
    xhr.setRequestHeader("X-Linky-CSRF", csrf);
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      last = Date.now();
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    // Subido el último byte, el servidor cifra y guarda: no cuenta como detenida.
    xhr.upload.onload = () => {
      last = Date.now() + STALL_MS;
      onProgress(1);
    };
    xhr.onabort = done;
    xhr.onload = () => {
      done();
      const body = (xhr.response ?? {}) as Attachment & ErrorBody;
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body);
      if (!retried && isRenewable(xhr.status, body)) {
        return void renewSession()
          .then(() => uploadFile(file, onProgress, signal, true))
          .then(resolve, reject);
      }
      reject(new ApiError(body.error ?? MSG.internal, xhr.status));
    };
    xhr.onerror = () => {
      done();
      reject(new ApiError(MSG.network, 0));
    };
    signal?.addEventListener("abort", () => {
      done();
      xhr.abort();
    });
    const form = new FormData();
    form.append("file", file, file.name);
    xhr.send(form);
  });
}

/** Transcribe un trozo de dictado; `context` (lo último dictado) ayuda a continuar la frase. */
export async function transcribe(audio: Blob, context = "", signal?: AbortSignal): Promise<string> {
  const form = new FormData();
  form.append("context", context); // antes del audio: el servidor lee los campos que llegan primero
  const ext = /ogg/.test(audio.type) ? "ogg" : /mp4|m4a|aac/.test(audio.type) ? "m4a" : "webm";
  form.append("audio", audio, `dictado.${ext}`);
  const res = await send("POST", "/api/transcribe", { body: form, signal });
  const data = (await res.json().catch(() => ({}))) as { text?: string } & ErrorBody;
  if (!res.ok) throw new ApiError(data.error ?? MSG.sttUnavailable, res.status, data.code, Number(res.headers.get("retry-after")) || undefined);
  // Respuesta cortada a la mitad o de un proxy: sin el texto, el trozo no se da por transcrito.
  if (typeof data.text !== "string") throw new ApiError(MSG.network, 0);
  return data.text;
}

/** Lee una respuesta SSE; cada evento llega a onEvent. Devuelve si el servidor la cerró completa (evento «done»). */
async function readEvents(res: Response, onEvent: (e: StreamEvent) => void): Promise<boolean> {
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as ErrorBody;
    throw new ApiError(data.error ?? MSG.internal, res.status, data.code);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let finished = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return finished;
    buffer += value;
    let i: number;
    while ((i = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const e = JSON.parse(line.slice(6)) as StreamEvent;
        finished ||= e.type === "done";
        onEvent(e);
      }
    }
  }
}

/** Pide un turno y lo sigue en vivo. Cortar la señal solo deja de mirarlo: el turno sigue en el servidor. */
export async function stream(body: unknown, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<boolean> {
  return readEvents(await send("POST", "/api/chat", { headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(body), signal }), onEvent);
}

/** Vuelve a un chat: primero la conversación como va y después lo que falte en vivo. */
export async function followChat(id: string, onEvent: (e: StreamEvent) => void, signal: AbortSignal): Promise<boolean> {
  return readEvents(await send("GET", `/api/conversations/${id}/stream`, { headers: { Accept: "text/event-stream" }, signal }), onEvent);
}
