/**
 * Configuración del servidor web, solo por variables de entorno (validadas al arrancar).
 * Proveedor de IA, claves y modelo se fijan aquí: ninguna persona tiene que configurar su IA.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { recordSecretAccess } from "../../agent/lib/security/secretAudit.js";
import { LIMITS, USO_TOPES } from "../shared/limits.js";
import { parseChatWebhook } from "./backup/chat-alerts.js";
import { parseEffort } from "./ai/claude.js";

const Provider = z.enum(["none", "openai", "anthropic", "google", "vertex", "mistral", "deepseek"]);
/** Variable de la clave de cada proveedor (Vertex usa la identidad de Google Cloud, no una clave). */
export const AI_KEY_ENV = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", google: "GOOGLE_GENERATIVE_AI_API_KEY", mistral: "MISTRAL_API_KEY", deepseek: "DEEPSEEK_API_KEY" } as const;
export type ProviderId = z.infer<typeof Provider>;

const tope = (k: keyof typeof USO_TOPES) => z.coerce.number().int().min(USO_TOPES[k].min).max(USO_TOPES[k].max).default(USO_TOPES[k].def);

const Env = z.object({
  NODE_ENV: z.string().default("production"),
  LINKY_WEB_HOST: z.string().default("127.0.0.1"),
  LINKY_WEB_PORT: z.coerce.number().int().min(1).max(65535).default(4780),
  /** Origen público (https) cuando corre detrás de un proxy TLS; obligatorio fuera de loopback. */
  LINKY_WEB_PUBLIC_URL: z.string().url().optional(),
  /** Otras direcciones https por las que se entra (p. ej. la IP del servidor del área), separadas por coma. */
  LINKY_WEB_EXTRA_URLS: z.string().optional(),
  /** 1 cuando se entra desde internet (compose.publicado.yml). */
  LINKY_WEB_PUBLICADO: z.enum(["0", "1"]).default("0"),
  LINKY_WEB_DATA_DIR: z.string().optional(),
  /** multi: cada persona entra con su correo y contraseña. single: sin cuentas (solo para pruebas y usos sin pantalla). */
  LINKY_WEB_TENANCY: z.enum(["single", "multi"]).default("multi"),
  /** Clave maestra (32 bytes base64). Sin ella, en el equipo de la persona se genera y guarda en el llavero del sistema. */
  LINKY_WEB_MASTER_KEY: z.string().optional(),
  /** Archivo con la clave maestra (secreto de Docker/Kubernetes); tiene prioridad sobre la variable. */
  LINKY_WEB_MASTER_KEY_FILE: z.string().optional(),
  /** keyring: llavero del sistema (equipo de la persona). vault: bóveda cifrada en el directorio de datos (servidores, Docker). */
  LINKY_WEB_SECRET_BACKEND: z.enum(["keyring", "vault"]).default("keyring"),
  /** 1 solo dentro de un contenedor cuyo puerto se publica únicamente en loopback del anfitrión. */
  LINKY_WEB_ALLOW_HTTP: z.enum(["0", "1"]).default("0"),
  /** 0 cuando no hay pantalla para abrir la ventana de inicio de sesión (Google, Ripor). */
  LINKY_WEB_INTERACTIVE_LOGIN: z.enum(["0", "1"]).default("1"),
  LINKY_WEB_OPEN_BROWSER: z.enum(["0", "1"]).default("1"),
  LINKY_WEB_MAX_UPLOAD_MB: z.coerce.number().min(1).max(100).default(LIMITS.uploadMbDefault),
  /** Duración máxima de un video de evidencia, en segundos, mientras el admin no ponga otra en el panel. */
  LINKY_WEB_VIDEO_SECONDS: tope("video"),
  LINKY_WEB_AUDIO_SECONDS: tope("audio"),
  LINKY_WEB_TRANSCRIBE_SECONDS: tope("transcripcion"),
  /** Cuota de adjuntos por persona: espacio total (MB) y número de archivos. */
  LINKY_WEB_FILE_QUOTA_MB: z.coerce.number().min(1).max(1_048_576).default(2048),
  LINKY_WEB_FILE_QUOTA_COUNT: z.coerce.number().int().min(1).max(1_000_000).default(5000),
  /** Retención de adjuntos desde la carga (docs/DATOS-SENSIBLES.md: 12 meses). */
  LINKY_WEB_FILE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(365),
  /** Horas que espera un adjunto cargado que ninguna conversación usa antes de borrarse. */
  LINKY_WEB_FILE_ORPHAN_HOURS: z.coerce.number().min(1).max(24 * 30).default(24),
  LINKY_WEB_SESSION_HOURS: z.coerce.number().min(1).max(24 * 30).default(24 * 7),
  /** Horas sin uso tras las que la sesión se cierra. */
  LINKY_WEB_IDLE_HOURS: z.coerce.number().min(0.25).max(24 * 30).default(12),
  /** gemini es otro nombre de google (Gemini por AI Studio), el que usa el panel de proveedores. */
  LINKY_AI_PROVIDER: z.preprocess((v) => (v === "gemini" ? "google" : v), Provider.default("none")),
  LINKY_AI_MODEL: z.string().optional(),
  /** Archivo con la clave del proveedor elegido (secreto de Docker). La variable de la clave, si está, tiene prioridad. */
  LINKY_AI_API_KEY_FILE: z.string().optional(),
  /** Cuánto piensa Claude: un nivel para todos o por modelo («claude-sonnet-5-5=low,claude-opus-5-5=medium»); ver ai/claude.ts. */
  LINKY_AI_EFFORT: z.string().optional(),
  LINKY_AI_MAX_STEPS: z.coerce.number().int().min(1).max(100).default(40),
  /** Presupuesto de contexto (caracteres) que se envía al modelo; lo más antiguo se resume. ~3,5 caracteres por token. */
  LINKY_AI_CONTEXT_CHARS: z.coerce.number().int().min(20_000).max(4_000_000).default(3_000_000),
  /** Topes de uso (shared/limits.ts). Lo que el admin guarde en el panel Inteligencia artificial tiene prioridad. */
  LINKY_AI_MAX_OUTPUT_TOKENS: tope("salida"),
  LINKY_AI_ATTACHMENT_CHARS: tope("adjuntos"),
  LINKY_AI_STEP_CHARS: tope("paso"),
  LINKY_AI_CALLS_PER_TURN: tope("llamadas"),
  LINKY_AI_DAILY_TOKENS: tope("diario"),
  /** Embeddings para la memoria: auto (el del proveedor si lo tiene), none (búsqueda por palabras) o uno explícito. */
  LINKY_EMBED_PROVIDER: z.enum(["auto", "none", "openai", "google", "vertex", "mistral"]).default("auto"),
  LINKY_EMBED_MODEL: z.string().optional(),
  LINKY_STT_PROVIDER: z.enum(["browser", "openai"]).default("browser"),
  LINKY_STT_MODEL: z.string().optional(),
  /** «Continuar con Google»: aplicación OAuth de la empresa (id, archivo con el secreto) y dominio de las cuentas admitidas. */
  LINKY_GOOGLE_CLIENT_ID: z.string().optional(),
  LINKY_GOOGLE_CLIENT_SECRET_FILE: z.string().optional(),
  LINKY_GOOGLE_DOMAIN: z.string().optional(),
  /** Organización de Azure DevOps del área: llena el conector de Azure (sin ella, la principal del owner o de un admin). */
  LINKY_AZURE_ORG: z.string().optional(),
  /** PostgreSQL (servidor del área). Sin ella, SQLite en el directorio de datos. Mejor sin contraseña en la URL. */
  DATABASE_URL: z.string().optional(),
  /** Archivo con la contraseña de la base (secreto de Docker/Kubernetes); tiene prioridad sobre la de la URL. */
  LINKY_WEB_DATABASE_PASSWORD_FILE: z.string().optional(),
  /** Certificado (PEM) de la autoridad que firmó el del servidor de PostgreSQL, si no es una pública. */
  LINKY_WEB_DATABASE_CA_FILE: z.string().optional(),
  /** 1 solo en una red privada del mismo anfitrión (red interna de Docker Compose): permite sslmode=disable fuera de loopback. */
  LINKY_WEB_DATABASE_ALLOW_PLAINTEXT: z.enum(["0", "1"]).default("0"),
  /** 0 apaga la revisión programada de los recordatorios del registro diario (siguen disponibles a demanda). */
  LINKY_WEB_RECORDATORIOS: z.enum(["0", "1"]).default("1"),
  /** Respaldos automáticos de la base y los adjuntos: cada cuántas horas (0 los apaga) y cuántos se conservan. */
  LINKY_WEB_RESPALDO_CADA_H: z.coerce.number().min(0).max(24 * 30).default(24),
  LINKY_WEB_RESPALDO_RETENER: z.coerce.number().int().min(1).max(365).default(7),
  /** Carpeta de los respaldos. Mejor un volumen o disco distinto del de los datos. Por defecto, respaldos/ en el directorio de datos. */
  LINKY_WEB_RESPALDO_DIR: z.string().optional(),
  /** Porcentaje de uso del disco desde el que el panel de administración avisa. */
  LINKY_WEB_DISCO_ALERTA_PCT: z.coerce.number().int().min(50).max(99).default(85),
  /** Webhook entrante de Google Chat al que se avisan las alertas de la plataforma. Es un secreto: solo https://chat.googleapis.com. */
  LINKY_WEB_ALERTAS_CHAT_WEBHOOK: z.string().optional(),
  /**
   * Cliente OAuth de Google Cloud para la cuenta del área en Google Chat (Chat API con OAuth de usuario). Opcional: también lo
   * puede pegar el admin en Conectores; sin ninguno de los dos, se usa el de «Continuar con Google» si está.
   */
  LINKY_GOOGLE_CHAT_CLIENT_ID: z.string().optional(),
  LINKY_GOOGLE_CHAT_CLIENT_SECRET_FILE: z.string().optional(),
});

export type Config = ReturnType<typeof loadConfig>;

type EnvVars = z.infer<typeof Env>;

function databaseOf(e: Pick<EnvVars, "DATABASE_URL" | "LINKY_WEB_DATABASE_PASSWORD_FILE" | "LINKY_WEB_DATABASE_CA_FILE" | "LINKY_WEB_DATABASE_ALLOW_PLAINTEXT">) {
  const databaseUrl = e.DATABASE_URL?.trim();
  if (databaseUrl && e.LINKY_WEB_DATABASE_PASSWORD_FILE) recordSecretAccess("database.password", "read", "ok", "file");
  return databaseUrl
    ? {
        url: databaseUrl,
        password: e.LINKY_WEB_DATABASE_PASSWORD_FILE ? readFileSync(e.LINKY_WEB_DATABASE_PASSWORD_FILE, "utf8").trim() : undefined,
        ca: e.LINKY_WEB_DATABASE_CA_FILE ? readFileSync(e.LINKY_WEB_DATABASE_CA_FILE, "utf8") : undefined,
        allowPlaintext: e.LINKY_WEB_DATABASE_ALLOW_PLAINTEXT === "1",
      }
    : null;
}

/** Aplicación de Google para «Continuar con Google»; null si no está completa (queda la dirección iCal). */
function chatClientOf(e: Pick<EnvVars, "LINKY_GOOGLE_CHAT_CLIENT_ID" | "LINKY_GOOGLE_CHAT_CLIENT_SECRET_FILE">) {
  const id = e.LINKY_GOOGLE_CHAT_CLIENT_ID?.trim();
  const file = e.LINKY_GOOGLE_CHAT_CLIENT_SECRET_FILE?.trim();
  if (!id) return null;
  const secret = file && existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (!secret) throw new Error("LINKY_GOOGLE_CHAT_CLIENT_ID necesita el secreto del cliente en el archivo de LINKY_GOOGLE_CHAT_CLIENT_SECRET_FILE.");
  return { id, secret };
}

function googleOf(e: Pick<EnvVars, "LINKY_GOOGLE_CLIENT_ID" | "LINKY_GOOGLE_CLIENT_SECRET_FILE" | "LINKY_GOOGLE_DOMAIN">, publicUrl: string) {
  const id = e.LINKY_GOOGLE_CLIENT_ID?.trim(), file = e.LINKY_GOOGLE_CLIENT_SECRET_FILE?.trim();
  if (!id) return null;
  const secret = file && existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (!secret) throw new Error("LINKY_GOOGLE_CLIENT_ID necesita el secreto de la aplicación en el archivo de LINKY_GOOGLE_CLIENT_SECRET_FILE.");
  // Google devuelve a la persona a la página principal; esta dirección exacta se registra en su consola.
  return { id, secret, domain: e.LINKY_GOOGLE_DOMAIN?.trim().toLowerCase() || null, redirectUri: `${publicUrl}/` };
}

function respaldoOf(e: Pick<EnvVars, "LINKY_WEB_RESPALDO_CADA_H" | "LINKY_WEB_RESPALDO_RETENER" | "LINKY_WEB_RESPALDO_DIR" | "LINKY_WEB_DISCO_ALERTA_PCT">, dataDir: string) {
  return {
    /** 0: respaldos automáticos apagados (el comando manual sigue disponible). */
    everyMs: Math.round(e.LINKY_WEB_RESPALDO_CADA_H * 3600_000),
    retain: e.LINKY_WEB_RESPALDO_RETENER,
    dir: path.resolve(e.LINKY_WEB_RESPALDO_DIR?.trim() || path.join(dataDir, "respaldos")),
    diskAlertPct: e.LINKY_WEB_DISCO_ALERTA_PCT,
  };
}

/** Lo que usan el respaldo y la restauración: directorio de datos, base y política de respaldos. Sin clave maestra ni proveedor de IA. */
export function loadStorageConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = Env.pick({
    LINKY_WEB_DATA_DIR: true,
    DATABASE_URL: true,
    LINKY_WEB_DATABASE_PASSWORD_FILE: true,
    LINKY_WEB_DATABASE_CA_FILE: true,
    LINKY_WEB_DATABASE_ALLOW_PLAINTEXT: true,
    LINKY_WEB_RESPALDO_CADA_H: true,
    LINKY_WEB_RESPALDO_RETENER: true,
    LINKY_WEB_RESPALDO_DIR: true,
    LINKY_WEB_DISCO_ALERTA_PCT: true,
  }).parse(env);
  const dataDir = path.resolve(e.LINKY_WEB_DATA_DIR ?? path.join(homedir(), ".linky-web"));
  return { dataDir, database: databaseOf(e), respaldo: respaldoOf(e, dataDir) };
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

const within = (file: string, dir: string) => {
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** Avisos sobre dónde está la clave maestra: dentro de la carpeta de datos o de respaldos viaja con lo que cifra. */
export function masterKeyWarnings(config: Pick<Config, "masterKeyFile" | "dataDir" | "respaldo">): string[] {
  const file = config.masterKeyFile;
  if (!file) return [];
  const dir = within(file, config.respaldo.dir) ? config.respaldo.dir : within(file, config.dataDir) ? config.dataDir : null;
  return dir
    ? [`La clave maestra (${file}) está dentro de ${dir}: quien copie esa carpeta se lleva la clave junto con lo que cifra. Muévela fuera de los datos y de los respaldos, y guarda una copia aparte.`]
    : [];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = Env.parse(env);
  // La lectura de la clave maestra se audita al usarla (resolveMasterKey); aquí solo se sabe de dónde viene.
  const masterKeySource = e.LINKY_WEB_MASTER_KEY_FILE ? ("file" as const) : ("env" as const);
  if (e.LINKY_WEB_MASTER_KEY_FILE) e.LINKY_WEB_MASTER_KEY = readFileSync(e.LINKY_WEB_MASTER_KEY_FILE, "utf8").trim();
  // Los SDK de los proveedores leen su clave del entorno: la del archivo se pone en la variable del proveedor elegido.
  const keyEnv = e.LINKY_AI_PROVIDER in AI_KEY_ENV ? AI_KEY_ENV[e.LINKY_AI_PROVIDER as keyof typeof AI_KEY_ENV] : null;
  if (keyEnv) {
    if (env[keyEnv]?.trim()) recordSecretAccess("ai.api-key", "read", "ok", "env");
    else if (e.LINKY_AI_API_KEY_FILE && existsSync(e.LINKY_AI_API_KEY_FILE)) {
      const key = readFileSync(e.LINKY_AI_API_KEY_FILE, "utf8").trim();
      if (key) env[keyEnv] = key;
      recordSecretAccess("ai.api-key", "read", key ? "ok" : "missing", "file");
    } else recordSecretAccess("ai.api-key", "read", "missing", e.LINKY_AI_API_KEY_FILE ? "file" : "env");
  }
  const loopback = LOOPBACK.has(e.LINKY_WEB_HOST);
  const httpOk = e.LINKY_WEB_ALLOW_HTTP === "1" && (!e.LINKY_WEB_PUBLIC_URL || LOOPBACK.has(new URL(e.LINKY_WEB_PUBLIC_URL).hostname));
  if (!loopback && !httpOk && !e.LINKY_WEB_PUBLIC_URL?.startsWith("https://")) {
    throw new Error("Fuera de loopback la web exige LINKY_WEB_PUBLIC_URL con https (detrás de un proxy TLS).");
  }
  const extraUrls = (e.LINKY_WEB_EXTRA_URLS ?? "").split(",").map((u) => u.trim()).filter(Boolean);
  for (const u of extraUrls) {
    if (!URL.canParse(u) || new URL(u).protocol !== "https:") throw new Error(`LINKY_WEB_EXTRA_URLS solo admite direcciones https: ${u}`);
  }
  // El equipo de la persona (solo se entra desde él) o un servidor para otras.
  const ownMachine = !e.LINKY_WEB_PUBLIC_URL || LOOPBACK.has(new URL(e.LINKY_WEB_PUBLIC_URL).hostname);
  if ((!ownMachine || e.LINKY_WEB_SECRET_BACKEND === "vault") && !e.LINKY_WEB_MASTER_KEY) {
    throw new Error("En un servidor la clave maestra va por LINKY_WEB_MASTER_KEY (o el gestor de secretos del despliegue).");
  }
  const database = databaseOf(e);
  const dataDir = path.resolve(e.LINKY_WEB_DATA_DIR ?? path.join(homedir(), ".linky-web"));
  const localOrigin = `http://${e.LINKY_WEB_HOST === "::1" ? "[::1]" : e.LINKY_WEB_HOST}:${e.LINKY_WEB_PORT}`;
  const origins = new Set<string>([localOrigin, `http://localhost:${e.LINKY_WEB_PORT}`, `http://127.0.0.1:${e.LINKY_WEB_PORT}`]);
  if (e.LINKY_WEB_PUBLIC_URL) origins.add(new URL(e.LINKY_WEB_PUBLIC_URL).origin);
  // El Host y el Origin solo se aceptan si son de estas direcciones (bloquea DNS rebinding).
  for (const u of extraUrls) origins.add(new URL(u).origin);
  // Servidor de desarrollo de Vite (proxy hacia este servidor).
  if (e.NODE_ENV === "development") origins.add("http://localhost:5173").add("http://127.0.0.1:5173");
  // Normalizada: sin el puerto por defecto (https://x:443 → https://x) ni barra final.
  const publicUrl = e.LINKY_WEB_PUBLIC_URL ? new URL(e.LINKY_WEB_PUBLIC_URL).href.replace(/\/$/, "") : localOrigin;
  return {
    dev: e.NODE_ENV === "development",
    host: e.LINKY_WEB_HOST,
    port: e.LINKY_WEB_PORT,
    publicUrl,
    published: e.LINKY_WEB_PUBLICADO === "1",
    google: googleOf(e, publicUrl),
    azureOrg: e.LINKY_AZURE_ORG?.trim().replace(/\/+$/, "") || null,
    origins,
    dataDir,
    respaldo: respaldoOf(e, dataDir),
    alertasChat: { webhook: e.LINKY_WEB_ALERTAS_CHAT_WEBHOOK?.trim() ? parseChatWebhook(e.LINKY_WEB_ALERTAS_CHAT_WEBHOOK) : null },
    reminders: e.LINKY_WEB_RECORDATORIOS === "1",
    tenancy: e.LINKY_WEB_TENANCY,
    /** La cuenta owner usa su ~/.linky y sus ventanas de inicio de sesión. */
    ownMachine,
    database,
    masterKey: e.LINKY_WEB_MASTER_KEY,
    masterKeySource,
    /** Archivo de la clave maestra, si llega por archivo (para avisar si queda junto a los datos o los respaldos). */
    masterKeyFile: e.LINKY_WEB_MASTER_KEY_FILE ? path.resolve(e.LINKY_WEB_MASTER_KEY_FILE) : null,
    secretBackend: e.LINKY_WEB_SECRET_BACKEND,
    // En un servidor la ventana se abriría allá, no en el equipo de la persona. En su equipo, solo para owner.
    interactiveLogin: e.LINKY_WEB_INTERACTIVE_LOGIN === "1" && ownMachine,
    openBrowser: e.LINKY_WEB_OPEN_BROWSER === "1" && loopback,
    /** La cuenta del área para Google Chat (sesión de su navegador, sin ventana): en el equipo de la persona o si el servidor tiene navegador. */
    /** Solo en el equipo de la persona: la cuenta del área también puede leer el espacio con el navegador de Linky. */
    areaChatBrowser: ownMachine,
    /** Cliente OAuth propio para la Chat API de la cuenta del área (si no, el que pegue el admin o el de «Continuar con Google»). */
    areaChatClient: chatClientOf(e),
    maxUploadBytes: Math.round(e.LINKY_WEB_MAX_UPLOAD_MB * 1024 * 1024),
    files: {
      videoSeconds: e.LINKY_WEB_VIDEO_SECONDS,
      audioSeconds: e.LINKY_WEB_AUDIO_SECONDS,
      transcribeSeconds: e.LINKY_WEB_TRANSCRIBE_SECONDS,
      quota: { maxBytes: Math.round(e.LINKY_WEB_FILE_QUOTA_MB * 1024 * 1024), maxFiles: e.LINKY_WEB_FILE_QUOTA_COUNT },
      retentionMs: e.LINKY_WEB_FILE_RETENTION_DAYS * 86_400_000,
      orphanGraceMs: e.LINKY_WEB_FILE_ORPHAN_HOURS * 3600_000,
    },
    sessionMs: e.LINKY_WEB_SESSION_HOURS * 3600_000,
    idleMs: Math.min(e.LINKY_WEB_IDLE_HOURS, e.LINKY_WEB_SESSION_HOURS) * 3600_000,
    ai: {
      provider: e.LINKY_AI_PROVIDER,
      model: e.LINKY_AI_MODEL,
      effort: parseEffort(e.LINKY_AI_EFFORT),
      maxSteps: e.LINKY_AI_MAX_STEPS,
      contextChars: e.LINKY_AI_CONTEXT_CHARS,
      topes: { salida: e.LINKY_AI_MAX_OUTPUT_TOKENS, adjuntos: e.LINKY_AI_ATTACHMENT_CHARS, paso: e.LINKY_AI_STEP_CHARS, llamadas: e.LINKY_AI_CALLS_PER_TURN, diario: e.LINKY_AI_DAILY_TOKENS, video: e.LINKY_WEB_VIDEO_SECONDS, audio: e.LINKY_WEB_AUDIO_SECONDS, transcripcion: e.LINKY_WEB_TRANSCRIBE_SECONDS },
    },
    embed: { provider: e.LINKY_EMBED_PROVIDER, model: e.LINKY_EMBED_MODEL },
    stt: { provider: e.LINKY_STT_PROVIDER, model: e.LINKY_STT_MODEL },
  };
}
