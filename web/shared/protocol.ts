/** Contrato entre el cliente y el servidor web de Linky (API REST + eventos del chat por SSE). */
import type { z } from "zod";
import type { DocFormat, DocIR } from "./documents.js";
import type { PermissionMode, Role, Tenancy } from "./roles.js";
import type { Schemas } from "./schemas.js";

/** doc: OpenDocument, RTF, Pages, Numbers y Keynote. */
export type FileKind = "image" | "pdf" | "word" | "sheet" | "slides" | "text" | "html" | "email" | "audio" | "video" | "doc";

export type Attachment = {
  id: string;
  name: string;
  mediaType: string;
  kind: FileKind;
  size: number;
  /** Solo al subirlo: lo que el servidor hizo con el archivo (p. ej. «HEIC convertida a JPEG»). */
  note?: string;
};

export type ToolPart = {
  type: "tool";
  id: string;
  name: string;
  label: string;
  status: "running" | "done" | "error";
  output?: string;
  ms?: number;
};

/** Lo que la tarjeta de aprobación le muestra a la persona antes de decidir. */
export type ApprovalCard = {
  title: string;
  /** Líneas del preview (o el encabezado, si hay `fields`). */
  summary: string[];
  /** Datos clave en pares etiqueta/valor (p. ej. fecha, horas, notas y evidencias de Ripor). */
  fields?: Array<{ label: string; value: string }>;
  warnings?: string[];
  /** Motivo por el que no se puede aprobar (sin preview vigente): la tarjeta solo deja cancelar. */
  blocked?: string;
  /** A qué Task o HU va lo que escribe esta tarjeta (etiqueta corta). */
  target?: string;
  /** Fotos de evidencia ligadas a esa Task o HU; visibles y editables antes de permitir. Solo en las tarjetas de Tasks. */
  evidence?: EvidencePhoto[];
  /** Las fotos se ven pero no se cambian aquí (el plan del día): para cambiarlas se pide otro plan. */
  evidenceLocked?: boolean;
};

/** Una foto de evidencia en la tarjeta de permiso: es un adjunto de la conversación. */
export type EvidencePhoto = { id: string; name: string; mediaType: string; /** A qué actividad va (plan del día). */ to?: string };

/** Cambio de una foto de evidencia: pasarla a otra tarjeta (`to`: id de su permiso), quitarla (null) o agregarla a esta. */
export type EvidenceEdit = { attachmentId: string; to: string | null };

export type ApprovalPart = ApprovalCard & {
  type: "approval";
  id: string;
  toolName: string;
  /** uncertain: no se sabe si la escritura quedó; se concilia antes de repetir. replaced: otro permiso ocupó su lugar. */
  status: "pending" | "approved" | "rejected" | "failed" | "uncertain" | "replaced";
  /** Por qué se pide permiso, en una frase. */
  why?: string;
  /** Se aplicó sin preguntar, por el modo de permiso de la persona. */
  auto?: PermissionMode;
  /** Salida completa de la escritura (detalle). */
  result?: string;
  /** Resultado en palabras para la persona. */
  outcome?: string[];
};

export type NoticePart = {
  type: "notice";
  tone: "info" | "warn" | "error";
  text: string;
  action?: "open-connectors" | "open-onboarding" | "open-chat" | "continue" | "open-automation";
  /** Con open-chat: cuál de sus chats (con open-automation: cuál automatización abrir en el lienzo). */
  chatId?: string;
};

export type TextPart = { type: "text"; text: string };

/** Un documento que Linky armó para la persona: su tarjeta con Ver y Descargar, cuánto ocupa y qué cambió frente a la versión anterior. */
export type FilePart = { type: "file"; file: Attachment; format: DocFormat; version: number; pages?: { unidad: string; n: number }; changes?: string[]; /** Una imagen de la persona en otro formato, no una figura armada por Linky. */ photo?: true };
/** Una versión de un documento, para verlas y compararlas en el visor. */
export type FileVersion = Attachment & { version: number; at: number; changes: string[]; pages?: { unidad: string; n: number } };

export type UiPart = TextPart | ToolPart | ApprovalPart | NoticePart | FilePart;

export type UiMessage = {
  id: string;
  role: "user" | "assistant";
  createdAt: number;
  text?: string;
  attachments?: Attachment[];
  parts?: UiPart[];
  /** La respuesta aún se está escribiendo; si queda así sin un turno en curso, es que se cortó. */
  live?: boolean;
  /** Un pedido que no se atendió (ver server/uso): la persona lo ve, pero no llega al modelo ni desde otro chat. */
  frenado?: boolean;
};

/** working: hay un turno en curso en el servidor. */
export type ConversationSummary = { id: string; title: string; updatedAt: number; working?: boolean };

export type Conversation = ConversationSummary & { messages: UiMessage[] };

export type StreamEvent =
  | { type: "conversation"; id: string; title: string }
  /** La conversación completa como va: lo primero que recibe quien vuelve a un chat que está trabajando. */
  | { type: "snapshot"; messages: UiMessage[] }
  | { type: "message"; message: UiMessage }
  | { type: "text"; delta: string }
  | { type: "part"; part: ToolPart | ApprovalPart | NoticePart | FilePart }
  | { type: "part-update"; id: string; patch: Partial<ToolPart> | Partial<ApprovalPart> }
  | { type: "error"; message: string }
  | { type: "done" };

export type AiStatus = { configured: boolean; provider: string | null; model: string | null };

export type SessionInfo = {
  /** mustChangePassword: debe cambiar la contraseña inicial. */
  user: { id: string; name: string; email: string | null; role: Role; mustChangePassword: boolean; permissionMode: PermissionMode };
  csrf: string;
  ai: AiStatus;
  stt: "server" | "browser";
  onboarded: boolean;
  tenancy: Tenancy;
  maxUploadMb: number;
  /** false en modo multi y en servidores sin pantalla: la ventana de inicio de sesión de Google y Ripor no se abre. */
  interactiveLogin: boolean;
  /** Está configurado «Continuar con Google» (la aplicación OAuth de la empresa). */
  googleSignIn: boolean;
  /** El admin publicó el puente de Google: cada persona conecta su Calendar, Gmail y hojas sin navegador en el servidor. */
  googleBridge: boolean;
  version: string;
};

export type { PermissionMode, Role, Tenancy } from "./roles.js";

/** Quién lleva la etiqueta de un líder en sus HU y Tasks abiertas de Azure (ver agent/lib/azure/team.ts). */
export type TeamTag = {
  etiqueta: string;
  personas: Array<{ nombre: string; correo?: string; hu: number; tasks: number; items: Array<{ id: number; tipo: string; titulo: string; estado: string; sprint: string; url: string }> }>;
  /** Correos de su equipo sin ningún item con la etiqueta. */
  sinEtiquetar: string[];
  recortado: boolean;
};

/** Solicitud de una persona a su líder, vista por cualquiera de las dos. */
export type LeaderRequest = {
  id: string;
  /** La otra persona: quien la pidió (recibidas) o quien la recibe (enviadas). */
  persona: string;
  correo: string | null;
  texto: string;
  items: number[];
  estado: "pendiente" | "hecha" | "rechazada" | "retirada";
  respuesta: string | null;
  creada: number;
  resuelta: number | null;
};
export type LeaderRequests = { recibidas: LeaderRequest[]; enviadas: LeaderRequest[]; /** A quién le llegaría una solicitud nueva (null: nadie). */ lider: string | null };

/** HU o Task como la muestra el panel de Azure (ver agent/lib/azure/explore.ts). */
export type AzureRow = {
  id: number;
  tipo: string;
  titulo: string;
  estado: string;
  fase: "planeado" | "en_curso" | "entregado" | "cerrado" | "removido";
  persona: string;
  correo?: string;
  sprint: string;
  etiquetas: string[];
  hu?: number;
  inicio?: string;
  entrega?: string;
  estimado?: number;
  hechas?: number;
  proyecto: string;
  url: string;
};
export type AzureBoard = {
  /** La cuenta de Azure de quien mira. */
  yo: { nombre: string; correo: string | null };
  proyecto: string;
  sprint: { name: string; path: string; start: string; finish: string } | null;
  /** Todo el proyecto, sin acotar a un sprint: porque se pidió o porque hoy no hay uno en curso. */
  completo: boolean;
  /** Había más de lo que se puede mostrar: es lo más reciente. */
  recortado?: boolean;
  sprints: Array<{ nombre: string; ruta: string; inicio: string; fin: string; actual: boolean }>;
  personas: Array<{ nombre: string; correo?: string; hu: number; tasks: number; abiertas: number; estimado: number; hechas: number }>;
  hus: Array<AzureRow & { tasks: AzureRow[]; ajena?: boolean }>;
  sueltas: AzureRow[];
};
/** Proyectos de todas las organizaciones conectadas (GET /api/azure/projects), con lo que la persona tiene en cada uno. */
export type AzureProjects = {
  proyectos: Array<{ org: string; organizacion: string; proyecto: string; /** De la organización principal. */ principal: boolean; /** El de su perfil. */ propio: boolean; abiertas: number; atrasadas: number; total: number }>;
  pendientes: Array<AzureRow & { org: string }>;
  errores: Array<{ organizacion: string; error: string }>;
};
/** Dónde se trabaja: sin indicarlo, el proyecto del perfil en la organización principal. */
export type AzurePlace = { org: string; proyecto: string };
/** Propuesta de cambios en Azure: lo que se escribiría, para mostrar antes de aplicar. */
export type AzureProposal = {
  snapshot: string;
  cambios: string[];
  avisos: string[];
  bloqueos: string[];
  /** Por qué conviene que la persona lo mire antes; null: es de rutina para su modo de permiso y se puede aplicar ya. */
  pide: string | null;
};
/** Todo de una HU o Task (GET /api/azure/items/:id). */
export type AzureDetail = AzureRow & {
  entregaReal?: string;
  creadaPor: string;
  campos: Array<{ campo: string; referencia: string; valor: string }>;
  tasks: AzureRow[];
  otrasTasks?: number;
  comentarios: Array<{ de: string; dia: string; texto: string }>;
  prs: Array<{ id: number; titulo: string; estado: string; de: string; url: string }>;
  commits: Array<{ sha: string; url: string }>;
  adjuntos: string[];
  enlaces: string[];
};
export type AzureApplied = { ok: boolean; resultados: Array<{ ok: boolean; id?: number; url?: string; detalle: string }>; permisoHuRetirado?: { organizacion: string; proyecto: string }; mensaje?: string };

/** «Puedo crear HU» en un proyecto: activo (Azure lo permitió) o pendiente de comprobar (la persona aún no conecta Azure). */
export type HuGrantView = { org: string; proyecto: string; estado: "activo" | "pendiente"; at: number };
/** `porRol`: su rol ya crea HU en todo proyecto (líder, admin, owner). `equipo`: a quién puede activárselo (líder y admin). */
export type HuPermissionView = {
  porRol: boolean;
  proyectos: HuGrantView[];
  equipo?: Array<{ id: string; nombre: string; porRol: boolean; proyectos: HuGrantView[] }>;
};
/** Resultado de activar o quitar: lo que respondió Azure al comprobarlo y cómo quedó. */
export type HuPermissionChange = {
  estado: "activo" | "pendiente" | "no";
  mensaje: string;
  comprobacion?: { puede: boolean; motivo: string; detalle: string; organizacion?: string; proyecto?: string; campos?: string[] };
  proyectos: HuGrantView[];
};

/** Persona vista por el admin: identidad, rol y estado de acceso. Nada de su contenido ni de sus secretos. */
export type AdminUser = {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  /** Líder a cargo de la persona (su equipo). */
  leaderId: string | null;
  /** Etiqueta de Azure del líder (System.Tags). */
  teamTag: string | null;
  /** Líder sin etiqueta puesta: la que Linky usa porque lo nombra (ver linky/access.ts), o null si no hay una sola. */
  teamTagDeducida: string | null;
  /** Su cuenta en Azure, si no es la misma de Linky. */
  azureAccount: string | null;
  /** «Puedo crear HU» por proyecto (ver HuGrantView). */
  huProjects: HuGrantView[];
  /** La contraseña la puso el admin y la persona aún no la cambia. */
  mustChangePassword: boolean;
  disabled: boolean;
  hasPassword: boolean;
  /** Bloqueada por intentos fallidos hasta esta hora (ms), o null. */
  lockedUntil: number | null;
  failures: number;
  createdAt: number;
};


/** Recordatorio del registro diario: un día laborable pendiente, con el texto y el pedido ya escrito para el chat. */
export type ReminderItem = { id: string; day: string; label: string; reasons: Array<"ripor" | "azure">; text: string; prompt: string };

/** Lo que ve la persona: sus preferencias y los días pendientes (vacío si los apagó). */
export type ReminderView = {
  enabled: boolean;
  /** HH:MM en la zona de la jornada (`timezone`). */
  hour: string;
  timezone: string;
  /** Última revisión (ms) o null si aún no hubo. */
  checkedAt: number | null;
  summary: string;
  reminders: ReminderItem[];
};

/** Lo que ve quien administra el área de cada persona: solo conteo y días pendientes, nunca el contenido de sus registros. */
export type AdminReminder = { userId: string; name: string; enabled: boolean; count: number; days: string[]; checkedAt: number | null };

/** Estado de una herramienta de la persona; "unknown" cuando no se pudo leer. */
export type IncorporationTool = "connected" | "missing" | "unknown";

/** Cómo va la incorporación de una persona: solo estados y un texto corto, nunca tokens, sesiones ni el contenido de sus registros. */
export type AdminIncorporation = {
  userId: string;
  name: string;
  email: string | null;
  /** Ya activó su cuenta (fijó su contraseña). */
  activated: boolean;
  tools: { azure: IncorporationTool; google: IncorporationTool; ripor: IncorporationTool; chat: IncorporationTool };
  firstRegistration: boolean;
  reminders: boolean;
  complete: boolean;
  /** Siguiente paso en una frase corta; null cuando ya terminó. */
  nextStep: string | null;
};

export type IncorporationReport = {
  generatedAt: number;
  summary: { total: number; complete: number; inProgress: number };
  people: AdminIncorporation[];
};

export type AuditEntry = { id: number; userId: string | null; who: string | null; action: string; detail: string | null; at: number };

/** Cómo terminó un intento de ingreso. */
export type LoginResult = "entro" | "clave" | "desconocida" | "desactivada" | "bloqueado";
export type LoginAttemptEntry = { id: string; userId: string | null; who: string | null; result: LoginResult; ip: string; device: string; at: number };

/** Acceso a un secreto (nombre lógico, nunca el valor). userId null: secreto del equipo (clave maestra, clave de la IA). */
export type SecretAccessEntry = {
  id: number;
  userId: string | null;
  who: string | null;
  actor: "web" | "cli" | "mcp";
  pid: number | null;
  secret: string;
  action: "read" | "write" | "delete";
  result: "ok" | "missing" | "error";
  backend: string;
  at: number;
};

export type ConnectorId = "azure" | "google" | "ripor" | "chat" | "dev" | "github";

export type ConnectorState = "connected" | "attention" | "disconnected" | "optional";

export type Connector = {
  id: ConnectorId;
  name: string;
  description: string;
  state: ConnectorState;
  details: string[];
  fix?: string;
  optional: boolean;
  /** Qué falla, en una línea por comprobación (solo lo que no está bien). */
  issues?: string[];
  /** Texto del estado cuando "Revisar" no dice qué falta (p. ej. "Falta configurar"). */
  label?: string;
  /** Solo Azure: hay al menos una organización con token que funciona. */
  hasOrg?: boolean;
  /** Solo Azure: la configuración inicial (proyecto, rol y horario) ya se guardó. */
  profileDone?: boolean;
  /** Solo Google: Calendar se lee con la dirección iCal secreta guardada. */
  calendarIcal?: boolean;
  /** Solo Ripor: hay una sesión que funciona, aunque falte elegir el proyecto. */
  riporSession?: boolean;
  /** Solo Google: la sesión del navegador de Linky está activa. */
  googleSession?: boolean;
  /** Solo Google: hay una cuenta conectada con «Continuar con Google». */
  googleAccount?: boolean;
  /** Solo Google: conectado por el puente (Apps Script). */
  googleBridge?: boolean;
  /** Solo Google: se actualiza por el navegador de la persona, mientras tiene Linky abierta. */
  googleByBrowser?: boolean;
  /** Cuenta conectada (nombre, correo o chat). */
  account?: string;
  /** Vencimiento de la credencial (YYYY-MM-DD), si se conoce. */
  expiresOn?: string;
  /** Cuándo se revisó por última vez. */
  checkedAt?: number;
  /** Algo conectado dejó de funcionar o no se pudo revisar. Que nunca se haya conectado no es un error. */
  error?: string;
  /** Solo Google: cada servicio por su lado. */
  parts?: Array<{ name: string; state: ConnectorState; text: string }>;
  /** Solo Azure: cada organización conectada. */
  orgs?: Array<{ organizationUrl: string; name: string; primary: boolean; state: "connected" | "expired" | "unanswered"; account?: string; expiresOn?: string }>;
  /** Solo GitHub: cada cuenta conectada (de empresa o personal). */
  githubAccounts?: GitHubAccountView[];
  /** Solo GitHub: el área configuró «Conectar con GitHub» (si no, solo con token). */
  githubDevice?: boolean;
};

export type GitHubAccountView = { login: string; host: string; state: "connected" | "expired" | "unanswered"; expiresOn?: string; detail?: string };

/** «Conectar con GitHub» en curso: el código corto y dónde escribirlo. El código de sondeo nunca sale del servidor. */
export type GitHubDeviceStart = { code: string; url: string; interval: number; expiresIn: number };
export type GitHubDeviceCheck = { state: "waiting"; interval: number } | { state: "connected"; account: string };

export type ConnectorsResponse = {
  connectors: Connector[];
  checkedAt: number;
  problems: string[];
  /** El diagnóstico no devolvió datos: el estado de los conectores no es fiable. */
  unreadable?: boolean;
};

export type OnboardingStepId = "azure" | "project" | "tag" | "work" | "who" | "schedule" | "google" | "ripor" | "meetings" | "chat" | "dev";

/** times: cuántas veces aparece en las semanas leídas. */
export type MeetingItem = { title: string; status: "confirmed" | "pending" | "ignored"; times?: number };

export type OnboardingSchedule = { mondayToThursday: { start: string; end: string }; friday: { start: string; end: string }; lunchStart: string; lunchEnd: string };
export type OnboardingDraft = z.infer<typeof Schemas.onboardingDraft>;
/** Lo que Azure dice de la persona, para que confirme en vez de escribir. `profile`: lo que ya había guardado. */
export type OnboardingDeduction = {
  organizationUrl: string;
  name: string;
  email?: string;
  project?: string;
  projects: Array<{ name: string; tasks: number }>;
  tag?: string;
  tags: Array<{ name: string; tasks: number }>;
  hus: Array<{ id: number; title: string; tasks: number }>;
  context?: string;
  profile?: { project: string; tag: string; occupation: string; context: string; schedule?: OnboardingSchedule; leads: boolean };
};
/** Lo que la persona usó en su último día reportado en Ripor. */
export type RiporDeduction = { date?: string; project: string; task: string; transport: string; projects: string[]; tasks: string[]; transports: string[] };

/** Perfil del onboarding: el mismo esquema que valida el servidor (shared/schemas.ts). */
export type ProfileForm = z.input<typeof Schemas.profile>;

export type FilePreview =
  | { kind: "html"; html: string }
  | { kind: "image"; mediaType: string; base64: string; note: string }
  | { kind: "sheet"; sheets: Array<{ name: string; rows: string[][]; truncated: boolean }> }
  | { kind: "text"; text: string; language: string; truncated: boolean }
  /** Documento armado por Linky: se muestra desde su contenido (tablas y gráficas incluidas), no desde el archivo. */
  | { kind: "document"; doc: DocIR }
  | { kind: "unsupported"; reason: string };

/** Filas clave de una base respaldada o restaurada (conteos, nunca contenido). */
export type BackupRows = { usuarios: number; conversaciones: number; memorias: number; adjuntos: number; total: number };

/** Un respaldo guardado, tal como lo ve el admin. */
export type BackupItem = { nombre: string; at: number; bytes: number; archivosAdjuntos: number; motor: "sqlite" | "postgres"; filas: BackupRows };

export type PlatformAlert = { id: string; nivel: "critico" | "atencion" | "info"; titulo: string; detalle: string };

export type PlatformDisk = { nombre: "datos" | "respaldos"; usadoPct: number; libreBytes: number; totalBytes: number; umbralPct: number };

/**
 * Estado de la plataforma para el admin: base, disco, respaldos, prueba de restauración, errores recientes y alertas.
 * Sin contenido de ninguna persona ni rutas del servidor.
 */
export type PlatformHealth = {
  estado: "ok" | "atencion" | "critico";
  generadoEn: number;
  base: { ok: boolean; motor: "sqlite" | "postgres"; latenciaMs: number };
  disco: PlatformDisk[];
  respaldos: {
    activo: boolean;
    cadaH: number;
    retener: number;
    enCurso: boolean;
    ultimo: { at: number; ok: boolean; nombre: string | null; bytes: number | null; duracionMs: number; error: string | null } | null;
    proximo: number | null;
    guardados: BackupItem[];
  };
  prueba: { at: number; ok: boolean; nombre: string | null; filas: BackupRows | null; duracionMs: number; error: string | null } | null;
  errores: Array<{ at: number; tipo: string; detalle: string }>;
  alertas: PlatformAlert[];
};
