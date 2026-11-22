/**
 * Contrato del almacenamiento de la web. Lo cumplen SQLite (equipo de una persona) y PostgreSQL (servidor del área):
 * las rutas, el chat y la memoria solo conocen esta interfaz.
 * Todo el contenido de la persona entra y sale en claro por aquí y se guarda cifrado (ver sealed.ts).
 */
import type { ConversationSummary, UiMessage } from "../../shared/protocol.js";

export type Role = "owner" | "admin" | "member";
export type UserRow = { id: string; name: string; email: string | null; role: Role; onboarded: boolean; createdAt: number };
export type SessionRow = { userId: string; csrf: string; expiresAt: number };
/**
 * Adjunto. `blob` es el nombre opaco del archivo cifrado en disco y `digest` la huella HMAC con la clave de la persona.
 * Los dos son null en un adjunto del formato anterior (`files/<persona>/<id>.bin`) que aún no se recifró.
 */
export type FileRow = { id: string; userId: string; name: string; mediaType: string; kind: string; size: number; blob: string | null; digest: string | null; createdAt: number };
export type FileQuota = { maxBytes: number; maxFiles: number };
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

/**
 * Historial del modelo tal como lo guarda Linky: los adjuntos van por id y se hidratan al enviar.
 * `summary` resume lo anterior a `summarizedUpTo` (el historial completo nunca se borra; solo deja de enviarse).
 */
export type StoredHistory = { messages: unknown[]; previews: Record<string, string>; dayPreviewFile?: string; summary?: string; summarizedUpTo?: number };

export type StoredConversation = { title: string; transcript: UiMessage[]; history: StoredHistory; updatedAt: number };

/** fact: lo que Linky debe recordar de la persona (entre chats). chunk: fragmento de una conversación, para buscar. */
export type MemoryKind = "fact" | "chunk";
export type MemoryRow = { id: string; kind: MemoryKind; conversationId: string | null; text: string; vector: number[] | null; createdAt: number };
export type NewMemory = { id: string; userId: string; kind: MemoryKind; conversationId: string | null; text: string; vector: number[] | null };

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

export interface Store {
  readonly backend: "sqlite" | "postgres";
  close(): Promise<void>;

  /** Auditoría: acción, resultado y conteos; nunca contenido ni secretos. */
  audit(userId: string | null, action: string, detail?: string): Promise<void>;

  // ---- usuarios
  /** Ids de todas las personas (tareas de mantenimiento: recifrado y limpieza de adjuntos). */
  userIds(): Promise<string[]>;
  userById(id: string): Promise<UserRow | null>;
  owner(): Promise<UserRow | null>;
  createUser(name: string, email: string | null, role: Role): Promise<UserRow>;
  updateUser(id: string, patch: { name?: string; onboarded?: boolean }): Promise<void>;

  // ---- invitaciones y sesiones (solo hashes: un volcado de la base no da acceso)
  createInvite(tokenHash: string, userId: string, ttlMs: number): Promise<void>;
  consumeInvite(tokenHash: string): Promise<string | null>;
  createSession(idHash: string, userId: string, csrf: string, ttlMs: number): Promise<void>;
  session(idHash: string): Promise<SessionRow | null>;
  deleteSession(idHash: string): Promise<void>;
  purgeExpired(): Promise<void>;

  // ---- conversaciones
  listConversations(userId: string): Promise<ConversationSummary[]>;
  createConversation(userId: string, title: string): Promise<string>;
  conversation(userId: string, id: string): Promise<StoredConversation | null>;
  saveConversation(userId: string, id: string, data: { transcript: UiMessage[]; history: StoredHistory }): Promise<void>;
  renameConversation(userId: string, id: string, title: string): Promise<boolean>;
  deleteConversation(userId: string, id: string): Promise<boolean>;
  /** Todos los ids de conversación de la persona, sin límite. */
  conversationIds(userId: string): Promise<string[]>;
  /** Borra conversaciones (y sus aprobaciones y fragmentos) y el registro de adjuntos de la persona. Los blobs los borra Files. */
  deleteUserData(userId: string): Promise<{ conversations: number; files: number }>;

  // ---- archivos (el contenido va cifrado en disco; aquí solo metadatos)
  /** Registra el adjunto si cabe en la cuota de la persona (se comprueba y se inserta de forma atómica). */
  addFile(f: FileRow, quota?: FileQuota): Promise<AddFileResult>;
  file(userId: string, id: string): Promise<FileRow | null>;
  fileUsage(userId: string): Promise<FileUsage>;
  /** Marca que una conversación usa esos adjuntos (ignora ids ajenos o inexistentes). Devuelve cuántos enlazó. */
  linkFiles(userId: string, conversationId: string, fileIds: string[]): Promise<number>;
  conversationFiles(userId: string, conversationId: string): Promise<string[]>;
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
  addMemory(m: NewMemory): Promise<void>;
  memories(userId: string, kind?: MemoryKind, limit?: number): Promise<MemoryRow[]>;
  countMemories(userId: string, kind: MemoryKind): Promise<number>;
  deleteMemory(userId: string, id: string): Promise<boolean>;
  deleteMemories(userId: string, kind: MemoryKind): Promise<number>;

  // ---- aprobaciones (escrituras que esperan el sí de la persona)
  addApproval(a: Omit<ApprovalRow, "status">): Promise<void>;
  approval(userId: string, id: string): Promise<ApprovalRow | null>;
  /** Pasa de pending al estado nuevo una sola vez (dos clics no aplican dos veces). */
  settleApproval(userId: string, id: string, status: ApprovalStatus): Promise<boolean>;
  pendingApprovals(userId: string, conversationId: string): Promise<string[]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Los ids de Linky son UUID; uno que no lo es no existe (en PostgreSQL, además, la columna lo rechazaría con error). */
export const isUuid = (v: string) => UUID.test(v);
