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

export function loadChatConfig(dataDir?: string): Promise<ChatConfig | null> {
  return readJsonFileOr<ChatConfig | null>(configPath(dataDir), null);
}

export async function saveChatConfig(cfg: ChatConfig, dataDir?: string): Promise<string> {
  if (!isConversationUrl(cfg.target.url)) throw new Error(`No es una conversación de Google Chat: ${cfg.target.url}`);
  const p = configPath(dataDir);
  await writePrivateJson(p, cfg);
  return p;
}
