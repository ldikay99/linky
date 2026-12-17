/** Configuración del chat de reporte (sin secretos): destino y estilo de la persona. */
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import { isConversationUrl } from "./browser.js";
import type { ChatTemplates } from "./dayMessages.js";

export type ChatConfig = {
  version: 1;
  /** Conversación donde la persona reporta inicio y cierre de jornada. */
  target: { url: string; title?: string; confirmedAt: string };
  /** Ejemplos de mensajes propios (con permiso) para imitar formato y largo. Solo local. */
  styleSamples?: { inicio?: string[]; cierre?: string[] };
  /** Tope de caracteres del mensaje (corto por defecto). */
  maxChars: number;
  /** Plantillas de inicio/cierre ajustadas al área de la persona (`chat template`). */
  templates?: Partial<ChatTemplates>;
};

const configPath = (dataDir?: string) => path.join(linkyDataDir(dataDir), "chat.json");

type Stored = Omit<ChatConfig, "target"> & Partial<Pick<ChatConfig, "target">>;

/** Chat de reporte conectado, o null. */
export async function loadChatConfig(dataDir?: string): Promise<ChatConfig | null> {
  const cfg = await loadChatPreferences(dataDir);
  return cfg?.target ? (cfg as ChatConfig) : null;
}

/** Formato y estilo guardados, aunque el chat esté desconectado. */
export const loadChatPreferences = (dataDir?: string): Promise<Stored | null> => readJsonFileOr<Stored | null>(configPath(dataDir), null);

/** Olvida el chat de reporte y conserva las plantillas, por si la persona lo conecta de nuevo. */
export async function disconnectChat(dataDir?: string): Promise<void> {
  const cfg = await loadChatPreferences(dataDir);
  if (cfg) await writePrivateJson(configPath(dataDir), { ...cfg, target: undefined });
}

/** Solo el formato de los mensajes (el destino lo pone el enlace del espacio). */
export async function saveChatTemplates(templates: Partial<ChatTemplates>, dataDir?: string): Promise<void> {
  const cfg = await loadChatPreferences(dataDir);
  await writePrivateJson(configPath(dataDir), { version: 1, maxChars: 600, ...cfg, templates });
}

export async function saveChatConfig(cfg: ChatConfig, dataDir?: string): Promise<string> {
  if (!isConversationUrl(cfg.target.url)) throw new Error(`No es una conversación de Google Chat: ${cfg.target.url}`);
  const p = configPath(dataDir);
  await writePrivateJson(p, cfg);
  return p;
}
