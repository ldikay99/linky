/**
 * Google Chat: login + elección del chat (onboarding), lectura, borradores y envío con aprobación.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isConversationUrl, loginAndPickChat } from "../chat/browser.js";
import { loadChatConfig, saveChatConfig } from "../chat/config.js";
import { readConversation, sendMessage } from "../chat/conversation.js";
import { DEFAULT_CHAT_TEMPLATES, deliveredOn, myOpenTasks, renderDayMessage } from "../chat/dayMessages.js";
import { jsonHash } from "../security/hash.js";
import { linkyDataDir } from "../security/paths.js";
import { readJsonFile, readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import { resolveAzureAccess } from "./azureCmd.js";
import { dateArg, type Argv } from "./args.js";
import { printJson, printUsage } from "./output.js";
import { todayYmd } from "../planning/dates.js";

export type ChatDraft = {
  text: string;
  targetUrl: string;
  createdAt: string;
  snapshotHash: string;
  /** Destino distinto del chat de reporte, elegido explícitamente con --to (también va en el hash). */
  explicitTarget?: boolean;
};
type SentLog = Array<{ snapshotHash: string; status: "sent" | "unknown"; at: string }>;

export function chatDraftHash(text: string, targetUrl: string): string {
  return jsonHash({ text, targetUrl });
}

const sentLogPath = (dataDir?: string) => path.join(linkyDataDir(dataDir), "chat-sent.json");

/** Registro de envíos dañado: error. Tratarlo como vacío permitiría reenviar un mensaje ya publicado. */
const loadSentLog = (dataDir?: string) => readJsonFileOr<SentLog>(sentLogPath(dataDir), []);

async function appendSentLog(entry: SentLog[number], dataDir?: string) {
  const log = (await loadSentLog(dataDir)).filter((e) => e.snapshotHash !== entry.snapshotHash);
  log.push(entry);
  await writePrivateJson(sentLogPath(dataDir), log);
}

async function requireTarget(dataDir?: string) {
  const cfg = await loadChatConfig(dataDir);
  if (!cfg) throw new Error("No hay chat configurado. Ejecuta: npm run linky -- chat login");
  return cfg;
}

export async function runChatCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "login") {
    const result = await loginAndPickChat({ dataDir, channel: a.arg("--channel") });
    const picked = result.conversation;
    if (!picked) {
      printJson({
        ok: false,
        error: "No se detectó una conversación abierta al cerrar. Repite y cierra la ventana estando dentro del chat.",
        siguiente: "npm run linky -- chat login",
        visited: result.visited,
      });
      process.exitCode = 1;
      return;
    }
    const prev = await loadChatConfig(dataDir);
    const p = await saveChatConfig(
      {
        version: 1,
        target: { url: picked.url, title: picked.title || undefined, confirmedAt: new Date().toISOString() },
        styleSamples: prev?.styleSamples,
        maxChars: prev?.maxChars ?? 600,
        templates: prev?.templates,
      },
      dataDir,
    );
    printJson({ ok: true, path: p, target: picked, siguiente: "Confirma con la persona que ese es el chat correcto." });
    return;
  }

  if (sub === "status") {
    printJson({ config: await loadChatConfig(dataDir) });
    return;
  }

  if (sub === "read") {
    const cfg = await requireTarget(dataDir);
    const messages = await readConversation(cfg.target.url, { limit: Math.max(1, Math.min(100, Number(a.arg("--limit") ?? 15) || 15)), dataDir });
    printJson({ target: cfg.target, messages });
    return;
  }

  if (sub === "template") {
    const cfg = await requireTarget(dataDir);
    const templates = { ...(cfg.templates ?? {}) };
    for (const key of ["inicio", "cierre", "item", "vacio"] as const) {
      const v = a.arg(`--${key}`);
      // "\n" escrito literalmente en la terminal = salto de línea.
      if (v !== undefined) templates[key] = v.replace(/\\n/g, "\n");
    }
    // Sin argumentos solo muestra el formato actual; no guarda.
    if (["inicio", "cierre", "item", "vacio"].some((k) => a.arg(`--${k}`) !== undefined)) {
      await saveChatConfig({ ...cfg, templates }, dataDir);
    }
    const sample = { id: 1234, title: "Ejemplo de tarea", state: "En curso", category: "InProgress", project: "Proyecto", url: "https://example.com" };
    printJson({
      templates: { ...DEFAULT_CHAT_TEMPLATES, ...templates },
      ejemploInicio: renderDayMessage("inicio", { dateYmd: todayYmd(), tareas: [sample] }, templates),
      ejemploCierre: renderDayMessage("cierre", { dateYmd: todayYmd(), entregadas: [sample], en_curso: [] }, templates),
      marcadores: "{fecha} {tareas} {entregadas} {en_curso}; por línea: {id} {titulo} {estado} {url}; \\n = salto de línea",
    });
    return;
  }

  if (sub === "draft") {
    const cfg = await requireTarget(dataDir);
    const file = a.arg("--file");
    let text = (file ? await readFile(file, "utf8") : a.arg("--text") ?? "").replace(/\r\n/g, "\n").trim();
    if (!text && (a.has("--inicio") || a.has("--cierre"))) {
      // Generado desde Azure (organización principal o --org) con la plantilla de la persona.
      const dateYmd = dateArg(a);
      const access = await resolveAzureAccess({ org: a.arg("--org"), dataDir });
      const open = await myOpenTasks({ organizationUrl: access.organizationUrl, auth: access.auth });
      text = a.has("--inicio")
        ? renderDayMessage("inicio", { dateYmd, tareas: open }, cfg.templates, cfg.maxChars)
        : renderDayMessage(
            "cierre",
            {
              dateYmd,
              entregadas: await deliveredOn({ organizationUrl: access.organizationUrl, auth: access.auth, dateYmd }),
              en_curso: open.filter((t) => t.category === "InProgress"),
            },
            cfg.templates,
            cfg.maxChars,
          );
    }
    if (!text) throw new Error('chat draft --inicio | --cierre [--date] | --text "<mensaje>" | --file <ruta>');
    // Otra conversación (p. ej. pedir una HU al líder): --to <url de Google Chat>.
    const to = a.arg("--to");
    if (to && !isConversationUrl(to)) throw new Error(`--to no es una conversación de Google Chat: ${to}`);
    const targetUrl = to ?? cfg.target.url;
    const maxChars = targetUrl === cfg.target.url ? cfg.maxChars : 1500;
    const blockers: string[] = [];
    if (text.length > maxChars) blockers.push(`Mensaje largo: ${text.length} > ${maxChars} caracteres. Resumir.`);
    const draft: ChatDraft = {
      text,
      targetUrl,
      createdAt: new Date().toISOString(),
      snapshotHash: chatDraftHash(text, targetUrl),
      explicitTarget: targetUrl !== cfg.target.url || undefined,
    };
    const out = a.arg("--out") ?? path.join(linkyDataDir(dataDir), "last-chat-draft.json");
    await writePrivateJson(out, draft);
    printJson({
      out,
      snapshotHash: draft.snapshotHash,
      destino: targetUrl === cfg.target.url ? cfg.target.title ?? cfg.target.url : targetUrl,
      mostrarAlUsuario: text,
      caracteres: text.length,
      blockers,
      siguiente: blockers.length
        ? "Corregir y repetir."
        : `Tras aprobación del usuario: npm run linky -- chat send --draft "${out}" --approve --snapshot ${draft.snapshotHash}`,
    });
    if (blockers.length) process.exitCode = 1;
    return;
  }

  if (sub === "send") {
    if (!a.has("--approve")) throw new Error("chat send requiere --approve (aprobación explícita del usuario sobre el borrador).");
    const file = a.arg("--draft") ?? path.join(linkyDataDir(dataDir), "last-chat-draft.json");
    const draft = await readJsonFile<ChatDraft>(file);
    const cfg = await requireTarget(dataDir);
    if (chatDraftHash(draft.text, draft.targetUrl) !== draft.snapshotHash) throw new Error("El borrador fue modificado: genera uno nuevo.");
    if (a.arg("--snapshot") !== draft.snapshotHash) throw new Error("--snapshot no coincide con el borrador aprobado.");
    if (draft.targetUrl !== cfg.target.url && !draft.explicitTarget) {
      throw new Error("El chat configurado cambió desde el borrador: genera uno nuevo.");
    }
    const prev = (await loadSentLog(dataDir)).find((e) => e.snapshotHash === draft.snapshotHash);
    if (prev && !a.has("--resend")) {
      throw new Error(
        prev.status === "sent"
          ? "Este mensaje ya se envió. No se duplica."
          : "El envío anterior quedó incierto: revisa con `chat read` antes de reenviar (--resend).",
      );
    }
    // Incierto hasta verificarlo: si el envío se corta a mitad, el siguiente intento pide revisar el chat antes.
    await appendSentLog({ snapshotHash: draft.snapshotHash, status: "unknown", at: new Date().toISOString() }, dataDir);
    const result = await sendMessage(draft.targetUrl, draft.text, { dataDir });
    if (result.verified) await appendSentLog({ snapshotHash: draft.snapshotHash, status: "sent", at: new Date().toISOString() }, dataDir);
    printJson({ ok: result.verified, verified: result.verified, lastMessages: result.lastMessages });
    if (!result.verified) process.exitCode = 1;
    return;
  }

  printUsage(`linky chat <login|status|read|template|draft|send>   (opcional: solo si el área reporta en Google Chat)
  login    [--channel chrome|msedge]   navegador visible: inicias sesión en Google, abres el chat de reporte y cierras la ventana
  status   chat configurado y plantillas
  read     [--limit 15]   últimos mensajes del chat (formato/estilo, verificación)
  template [--inicio "<texto>"] [--cierre "<texto>"] [--item "<línea>"] [--vacio "<texto>"]   formato del área (sin argumentos lo muestra)
  draft    --inicio | --cierre [--date] [--org] (desde Azure) o --text/--file [--to <url chat>]   prepara el mensaje y su hash
  send     [--draft <archivo>] --approve --snapshot <hash> [--resend]   publica (headless) y verifica; --resend solo tras revisar con read`, sub);
}
