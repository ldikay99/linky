/**
 * Contrato del almacenamiento de la web. Lo cumplen SQLite (equipo de una persona) y PostgreSQL (servidor del área):
 * las rutas, el chat y la memoria solo conocen esta interfaz.
 * Todo el contenido de la persona entra y sale en claro por aquí y se guarda cifrado (ver sealed.ts).
 */
import type { PuenteStore } from "./puente.js";
import type { ConversationSummary, UiMessage } from "../../shared/protocol.js";
import type { PermissionMode, Role } from "../../shared/roles.js";
import type { RiporShown } from "../linky/ripor.js";
import type { AccessStore } from "./access.js";
import type { AiStore } from "./ai.js";
import type { WorkStore } from "./work.js";
import type { KeyStore } from "./keyCheck.js";

export type { Role };
/**
 * role: uno solo por cuenta (ver shared/roles.ts). leaderId: el líder que la persona eligió (nadie más lo pone).
 * mustChangePassword: la contraseña la puso el admin y la persona debe cambiarla.
 */
export type UserRow = {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  leaderId: string | null;
  /** El líder confirmó que es de su equipo: solo entonces le llega lo que él comparte. */
  leaderConfirmed: boolean;
  /** Su cuenta en Azure (correo o usuario), si no es la misma de Linky: la vincula el admin en Personas. */
  azureAccount: string | null;
  mustChangePassword: boolean;
  /** Cuándo pide permiso antes de escribir (ver linky/permissions.ts). */
  permissionMode: PermissionMode;
  /** «Puedo crear HU» por proyecto de Azure (ver linky/huPermission.ts). */
  huProjects: HuGrant[];
  createdAt: number;
  disabledAt: number | null;
};
export type UserPatch = {
  name?: string;
  email?: string | null;
  role?: Role;
  disabledAt?: number | null;
  /** Cambiarlo quita la confirmación. */
  leaderId?: string | null;
  leaderConfirmed?: boolean;
  azureAccount?: string | null;
  mustChangePassword?: boolean;
  permissionMode?: PermissionMode;
  huProjects?: HuGrant[];
};
/**
 * «Puedo crear HU» en un proyecto: `activo` (Azure lo permitió al comprobarlo con el token de la persona) o `pendiente`
 * (lo activó su líder o un admin y la persona aún no tiene Azure conectado). `por`: quién lo activó; `at`: cuándo.
 */
export type HuGrant = { org: string; proyecto: string; estado: "activo" | "pendiente"; por: string; at: number };
/** La columna `hu_projects` (JSON): lo que no tiene forma de permiso se descarta. */
export function huGrantsOf(raw: unknown): HuGrant[] {
  try {
    const v = JSON.parse(String(raw ?? "[]")) as unknown;
    return Array.isArray(v)
      ? v.filter((g): g is HuGrant => Boolean(g) && typeof g.org === "string" && typeof g.proyecto === "string" && (g.estado === "activo" || g.estado === "pendiente")).map((g) => ({ org: g.org, proyecto: g.proyecto, estado: g.estado, por: String(g.por ?? ""), at: Number(g.at) || 0 }))
      : [];
  } catch {
    return [];
  }
}
/** El CSRF solo queda como hash: el token se deriva del id de sesión (ver auth.ts). */
export type SessionRow = { userId: string; csrfHash: string; expiresAt: number; lastSeen: number };
/** Intentos fallidos de inicio de sesión por llave (ver security/accounts.ts): cuenta, dirección, cuenta desde una dirección o equipo conocido. */
export type ThrottleRow = { failures: number; lastFailureAt: number; lockedUntil: number | null };
export type AuditRow = { id: number; userId: string | null; action: string; detail: string | null; at: number };
/**
 * Acceso a un secreto (ver agent/lib/security/secretAudit.ts): proceso (web, cli, mcp) y su pid, persona dueña del
 * secreto (null: del equipo, como la clave maestra), nombre lógico, acción, resultado y almacén. Sin el valor.
 */
export type SecretAccessRow = {
  id: number;
  userId: string | null;
  actor: "web" | "cli" | "mcp";
  pid: number | null;
  secret: string;
  action: "read" | "write" | "delete";
  result: "ok" | "missing" | "error";
  backend: string;
  at: number;
};
export type NewSecretAccess = Omit<SecretAccessRow, "id">;
/**
 * Adjunto. `blob` es el nombre opaco del archivo cifrado en disco y `digest` la huella HMAC con la clave de la persona.
 * Los dos son null en un adjunto del formato anterior (`files/<persona>/<id>.bin`) que aún no se recifró.
 */
export type FileRow = { id: string; userId: string; name: string; mediaType: string; kind: string; size: number; blob: string | null; digest: string | null; createdAt: number };
export type FileQuota = { maxBytes: number; maxFiles: number };
/**
 * Un archivo que armó el asistente, como una versión de su documento. `body` va cifrado: el contenido con el que se arma (para
 * cambiarlo sin volver a escribirlo) y qué cambió frente a la versión de la que salió.
 */
export type FileDocBody = { v: 1; /** El archivo de Drive del que se trajo y su versión (md5) al leerlo. */ drive?: { id: string; md5?: string }; spec?: unknown; autor?: string; fecha?: string; formato: string; cambios: string[]; medida?: { unidad: string; n: number }; /** Tamaño en pixeles de cada imagen. */ imagenes?: Record<string, { width: number; height: number }>; /** Los datos de un borrador de correo. */ correo?: { para?: string[]; cc?: string[]; cco?: string[]; asunto: string; texto: string; adjuntos?: string[] } };
export type FileDoc = { fileId: string; userId: string; rootId: string; fromId: string | null; version: number; body: FileDocBody; createdAt: number };

/** Un archivo con la conversación que lo usa y el documento del que es versión (rootId es su propio id si no es de ninguno). */
export type LinkedFile = FileRow & { conversationId: string; rootId: string; version: number };

export type FileUsage = { bytes: number; files: number };
export type AddFileResult = { ok: true } | { ok: false; exceeded: "bytes" | "files"; usage: FileUsage };
/** Lo necesario para borrar el contenido en disco de un adjunto. */
export type FileRef = { id: string; blob: string | null };
/**
 * Qué adjuntos purgar: cargados antes de `expireBefore` (plazo de retención) o, si ya están en el formato actual,
 * sin ninguna conversación que los use y cargados antes de `orphanBefore`. `only` limita la purga a esos ids.
 * Los recifrados desde el formato anterior sin conversación que los usara (keep_unlinked) solo se purgan por plazo.
 */
export type FilePurge = { orphanBefore: number; expireBefore: number; only?: string[] };
export type ApprovalRow = { id: string; userId: string; conversationId: string; toolCallId: string; toolName: string; input: Record<string, unknown>; status: string };
export type ApprovalStatus = "approved" | "rejected";

/** Recordatorios del registro diario: solo fechas y motivos, nunca el contenido de los registros. */
export type ReminderReason = "ripor" | "azure";
export type ReminderPrefs = { enabled: boolean; hour: string; lastRunDay: string | null; lastCheckedAt: number | null };
export type ReminderRow = { id: string; day: string; reasons: ReminderReason[]; createdAt: number };
/** Resultado de una revisión: lo que sigue pendiente. `resolve`: los días que no están aquí ya se completaron. */
export type ReminderSync = { pending: Array<{ day: string; reasons: ReminderReason[] }>; resolve: boolean; runDay: string | null; checkedAt: number };
/** Solicitud a un líder: qué se pide y sobre qué items de Azure. */
export type RequestStatus = "pendiente" | "hecha" | "rechazada" | "retirada";
export type RequestBody = { text: string; items: number[] };
export type RequestRow = RequestBody & { id: string; fromUser: string; toUser: string; status: RequestStatus; reply: string | null; createdAt: number; resolvedAt: number | null };
/** Hora por defecto del recordatorio (HH:MM, zona de la jornada). */
export const DEFAULT_REMINDER_HOUR = "18:00";

/**
 * Historial del modelo tal como lo guarda Linky: los adjuntos van por id y se hidratan al enviar.
 * `summary` resume lo anterior a `summarizedUpTo` (el historial completo nunca se borra; solo deja de enviarse).
 */
/** Una foto de evidencia: el adjunto cifrado y su copia descifrada del turno (ver linky/evidence.ts). */
export type EvidenceRef = { id: string; name: string; path: string; /** Solo en el plan del día: la actividad a la que va. */ to?: string };

/**
 * Vista previa de una Task. `evidence`: las fotos ligadas a ella (visibles y editables en la tarjeta); `input`: lo que se
 * pidió, para rehacer la vista previa si la persona cambia una foto; `label`: a qué Task o HU va.
 */
export type TaskCard = { text: string; file: string; key: string; assigned: boolean; label?: string; evidence?: EvidenceRef[]; input?: Record<string, unknown> };

export type StoredHistory = {
  messages: unknown[];
  previews: Record<string, string>;
  dayPreviewFile?: string;
  /** Fotos de evidencia del preview del día: se restauran al aplicarlo (ver linky/evidence.ts). */
  dayEvidence?: EvidenceRef[];
  /** Vistas previas de Tasks por su huella: cada permiso aplica la suya aunque haya otras después (ver linky/tools.ts). */
  taskCards?: Record<string, TaskCard>;
  /** Archivo de la última Task cuyo resultado quedó incierto, para conciliarla. */
  taskUncertain?: string;
  /** Vista previa de Ripor vigente (archivo propio y tarjeta) y las ya aplicadas (ver linky/ripor.ts). */
  ripor?: RiporShown;
  riporApplied?: string[];
  summary?: string;
  summarizedUpTo?: number;
  /** Herramientas a la vista en la conversación, en orden, y reglas que trajo el propio asistente (ver ai/select.ts). */
  tools?: string[];
  rules?: string[];
  /** Archivos de los que ya se avisó que no se leyeron completos, para no repetirlo en cada mensaje (ver uso/turno.ts). */
  sinLeer?: string;
  /** Hasta qué mensaje los resultados de herramientas viajan recortados (ver chat/engine.ts). */
  trimmedUpTo?: number;
  /** Razonamiento que Claude ya tuvo que descartar (dónde): las llamadas siguientes lo piden así (ver ai/claude.ts). */
  dropThinking?: string[];
};

export type StoredConversation = { title: string; transcript: UiMessage[]; history: StoredHistory; updatedAt: number };

/** fact: lo que Linky debe recordar de la persona (entre chats). chunk: fragmento de una conversación, para buscar. */
export type MemoryKind = "fact" | "chunk";
export type MemoryRow = { id: string; kind: MemoryKind; conversationId: string | null; text: string; vector: number[] | null; createdAt: number };
export type NewMemory = { id: string; userId: string; kind: MemoryKind; conversationId: string | null; text: string; vector: number[] | null };
/**
 * Búsqueda en la memoria hecha en la base, siempre dentro de una persona. Devuelve las `limit` filas con más puntaje
 * BM25 (desde `offset`) y, si `recent` > 0, también las `recent` más recientes con vector (candidatas a la similitud
 * semántica, que se calcula en la web porque el vector va cifrado). `limit` y `recent` se acotan a MEMORY_SEARCH_MAX.
 */
export type MemorySearch = { kind?: MemoryKind; excludeConversation?: string; limit: number; offset?: number; recent?: number };
/** Fila candidata con su puntaje BM25 (0 si solo llegó por reciente). */
export type MemoryCandidate = MemoryRow & { lexical: number };
export type MemoryReindex = { indexed: number; failed: number };

/** PostgreSQL: conexión ya validada (ver config.ts y postgres.ts). Sin ella se usa SQLite en el directorio de datos. */
export type DatabaseConfig = {
  url: string;
  /** Contraseña leída de un archivo de secreto; tiene prioridad sobre la de la URL. */
  password?: string;
  /** Certificado de la autoridad que firmó el del servidor (PEM), para verificar la conexión TLS. */
  ca?: string;
  /** 1 solo en una red privada del mismo anfitrión (p. ej. la red interna de Docker Compose). */
  allowPlaintext?: boolean;
  /** Esquema propio (pruebas aisladas). Por defecto, el del usuario de la base. */
  schema?: string;
};

/** Incluye los proveedores de IA y el consumo por persona (ai.ts), el trabajo entre personas (work.ts) y lo de Google (puente.ts). */
export interface Store extends AccessStore, AiStore, WorkStore, PuenteStore, KeyStore {
  readonly backend: "sqlite" | "postgres";
  close(): Promise<void>;

  /** Auditoría: acción, resultado y conteos; nunca contenido ni secretos. */
  audit(userId: string | null, action: string, detail?: string): Promise<void>;

  /** Lo más reciente primero. */
  auditEntries(limit: number): Promise<AuditRow[]>;
  /** Solo las de estas acciones, lo más reciente primero. */
  auditOf(actions: string[], limit: number): Promise<AuditRow[]>;
  /** Personas con al menos una entrada de auditoría de alguna de estas acciones (solo quién, nunca el detalle). */
  usersWithAudit(actions: string[]): Promise<Set<string>>;

  /** Registra accesos a secretos (en orden). Solo crece, como la auditoría. */
  addSecretAccess(entries: NewSecretAccess[]): Promise<void>;
  /** Lo más reciente primero. */
  secretAccessEntries(limit: number): Promise<SecretAccessRow[]>;

  // ---- usuarios (el correo se guarda en minúsculas y es único)
  /** Ids de todas las personas (tareas de mantenimiento: recifrado y limpieza de adjuntos). */
  userIds(): Promise<string[]>;
  userById(id: string): Promise<UserRow | null>;
  userByEmail(email: string): Promise<UserRow | null>;
  listUsers(): Promise<UserRow[]>;
  owner(): Promise<UserRow | null>;
  createUser(name: string, email: string | null, role: Role): Promise<UserRow>;
  /** El líder confirma o quita a quien lo tiene elegido en ese momento. false: ya no lo tiene. */
  confirmLeader(id: string, leaderId: string, yes: boolean): Promise<boolean>;
  updateUser(id: string, patch: UserPatch): Promise<void>;

  // ---- contraseñas (solo el hash argon2id) e intentos fallidos
  passwordHash(userId: string): Promise<string | null>;
  setPassword(userId: string, hash: string): Promise<void>;
  throttle(key: string): Promise<ThrottleRow | null>;
  /** Suma un intento fallido y devuelve cuántos van; si el último fue hace más de `resetMs`, vuelve a contar desde 1. */
  addFailure(key: string, resetMs: number): Promise<number>;
  lockThrottle(key: string, until: number): Promise<void>;
  clearThrottle(key: string): Promise<void>;
  /** Lo de una cuenta en todas sus llaves: fallos sumados y el bloqueo que vence de último. `hash`: la huella del correo. */
  accountThrottle(hash: string): Promise<ThrottleRow | null>;
  clearAccountThrottle(hash: string): Promise<void>;

  // ---- sesiones (solo hashes: un volcado de la base no da acceso)
  createSession(idHash: string, userId: string, csrfHash: string, ttlMs: number): Promise<void>;
  /** La sesión vigente; si venció o lleva más de `idleMs` sin uso, se borra y devuelve null. */
  session(idHash: string, idleMs: number): Promise<SessionRow | null>;
  deleteSession(idHash: string): Promise<void>;
  /** Cierra todas las sesiones de la persona (menos `exceptHash`, si se indica). Devuelve cuántas cerró. */
  deleteSessions(userId: string, exceptHash?: string): Promise<number>;
  /** Borra sesiones vencidas o inactivas e intentos fallidos viejos. */
  purgeExpired(idleMs: number): Promise<void>;

  // ---- conversaciones
  listConversations(userId: string): Promise<ConversationSummary[]>;
  createConversation(userId: string, title: string): Promise<string>;
  conversation(userId: string, id: string): Promise<StoredConversation | null>;
  saveConversation(userId: string, id: string, data: { transcript: UiMessage[]; history: StoredHistory }): Promise<void>;
  renameConversation(userId: string, id: string, title: string): Promise<boolean>;
  deleteConversation(userId: string, id: string): Promise<boolean>;
  /** Todos los ids de conversación de la persona, sin límite. */
  conversationIds(userId: string): Promise<string[]>;
  /**
   * Borra todo el contenido de la persona: conversaciones (con sus aprobaciones), toda su memoria (recuerdos y
   * fragmentos, con texto y vector cifrados) y el registro de adjuntos. Los blobs los borra Files.
   */
  deleteUserData(userId: string): Promise<{ conversations: number; memories: number; files: number }>;

  // ---- archivos (el contenido va cifrado en disco; aquí solo metadatos)
  /** Registra el adjunto si cabe en la cuota de la persona (se comprueba y se inserta de forma atómica). */
  addFile(f: FileRow, quota?: FileQuota): Promise<AddFileResult>;
  file(userId: string, id: string): Promise<FileRow | null>;
  fileUsage(userId: string): Promise<FileUsage>;
  /** Marca que una conversación usa esos adjuntos (ignora ids ajenos o inexistentes). Devuelve cuántos enlazó. */
  linkFiles(userId: string, conversationId: string, fileIds: string[]): Promise<number>;
  conversationFiles(userId: string, conversationId: string): Promise<string[]>;
  /** Los archivos que usan las conversaciones de la persona (o solo una), del más reciente al más viejo. Uno usado en dos sale dos veces. */
  linkedFiles(userId: string, o: { conversationId?: string; limit: number }): Promise<LinkedFile[]>;
  /** Anota el archivo como versión de un documento (ver FileDoc). Se borra con su archivo. */
  addFileDoc(d: FileDoc): Promise<void>;
  fileDoc(userId: string, fileId: string): Promise<FileDoc | null>;
  /** Todas las versiones de un documento, de la primera a la última. */
  fileVersions(userId: string, rootId: string): Promise<FileDoc[]>;
  /** Borra los registros que cumplen la regla de purga y devuelve qué borrar en disco. */
  purgeFiles(userId: string, rule: FilePurge): Promise<FileRef[]>;
  /** Adjuntos del formato anterior, pendientes de recifrar. */
  legacyFiles(userId: string): Promise<FileRow[]>;
  /**
   * Pasa un adjunto al formato actual una sola vez (false si otra instancia ya lo hizo). keepUnlinked: ninguna
   * conversación lo usa; se conserva hasta su plazo en vez de tratarlo como huérfano.
   */
  upgradeFile(userId: string, id: string, blob: string, digest: string, keepUnlinked: boolean): Promise<boolean>;
  /** Nombres en disco de los adjuntos registrados de la persona. */
  fileBlobs(userId: string): Promise<string[]>;

  // ---- memoria (texto y vector cifrados: un vector también puede revelar el contenido)
  /** Guarda la fila y su entrada en el índice de términos (huellas HMAC de la persona) en la misma transacción. */
  addMemory(m: NewMemory): Promise<void>;
  /** Cambia el texto de un recuerdo (y su índice) y lo deja como el más reciente. false: no existe o no es un recuerdo suyo. */
  updateFact(userId: string, id: string, text: string, vector: number[] | null): Promise<boolean>;
  searchMemories(userId: string, query: string, opts: MemorySearch): Promise<MemoryCandidate[]>;
  /** Id del recuerdo con las mismas palabras (sin tildes, mayúsculas ni palabras vacías), o null. */
  findFact(userId: string, text: string): Promise<string | null>;
  /** Indexa las filas que aún no tienen índice (las de antes de 0006). Idempotente; lo corre openStore al arrancar. */
  reindexMemories(): Promise<MemoryReindex>;
  memories(userId: string, kind?: MemoryKind, limit?: number): Promise<MemoryRow[]>;
  countMemories(userId: string, kind: MemoryKind): Promise<number>;
  deleteMemory(userId: string, id: string): Promise<boolean>;
  deleteMemories(userId: string, kind: MemoryKind): Promise<number>;

  // ---- aprobaciones (escrituras que esperan el sí de la persona)
  addApproval(a: Omit<ApprovalRow, "status">): Promise<void>;
  approval(userId: string, id: string): Promise<ApprovalRow | null>;
  /** Pasa de pending al estado nuevo una sola vez (dos clics no aplican dos veces). */
  /** Cambia lo que se escribirá al permitir (solo mientras sigue pendiente). false: no existe o ya se resolvió. */
  updateApproval(userId: string, id: string, input: Record<string, unknown>): Promise<boolean>;
  settleApproval(userId: string, id: string, status: ApprovalStatus): Promise<boolean>;
  pendingApprovals(userId: string, conversationId: string): Promise<string[]>;

  // ---- recordatorios del registro diario (fechas y motivos; sin contenido)
  /** Preferencias de la persona; sin fila, las de por defecto (activados, hora DEFAULT_REMINDER_HOUR). */
  reminderPrefs(userId: string): Promise<ReminderPrefs>;
  /** Con otra hora, el aviso de hoy vuelve a quedar por salir. */
  setReminderPrefs(userId: string, patch: { enabled?: boolean; hour?: string }): Promise<ReminderPrefs>;
  /** Del día más antiguo al más reciente. */
  reminders(userId: string): Promise<ReminderRow[]>;
  /**
   * Aplica una revisión sin duplicar (un recordatorio por persona y día): crea los días nuevos, actualiza los motivos
   * y, con `resolve`, borra los que ya no están pendientes. Anota cuándo se revisó y, con `runDay`, que ese día ya corrió.
   */
  syncReminders(userId: string, sync: ReminderSync): Promise<{ created: number; resolved: number }>;
  clearReminders(userId: string): Promise<number>;

  // ---- solicitudes al líder (las ven solo quien pide y quien recibe)
  addRequest(r: RequestBody & { fromUser: string; toUser: string }): Promise<string>;
  /** Las que recibió o las que envió, de la más reciente a la más antigua; las pendientes primero. */
  requests(userId: string, box: "recibidas" | "enviadas", limit?: number): Promise<RequestRow[]>;
  /** Resuelve una pendiente, una sola vez: quien la recibió (hecha, rechazada) o quien la envió (retirada). */
  settleRequest(userId: string, id: string, status: Exclude<RequestStatus, "pendiente">, reply?: string): Promise<boolean>;
}

/** Tope de filas por búsqueda en la memoria: nunca se trae toda la memoria de la persona. */
export const MEMORY_SEARCH_MAX = 500;

/** Los intentos fallidos se olvidan tras un día sin fallos (y la purga borra esas filas). */
export const THROTTLE_KEEP_MS = 24 * 3600_000;
/** Llaves de los intentos de una cuenta, para SQL: la suya y los comienzos de las que la combinan con una dirección o un equipo. */
export const accountKeys = (hash: string): [string, string, string] => [`cuenta:${hash}`, `par:${hash.slice(0, 32)}%`, `equipo:${hash.slice(0, 32)}%`];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Los ids de Linky son UUID; uno que no lo es no existe (en PostgreSQL, además, la columna lo rechazaría con error). */
export const isUuid = (v: string) => UUID.test(v);
