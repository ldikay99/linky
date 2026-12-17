/**
 * Google Chat: login + elección del chat (onboarding), lectura, borradores y envío con aprobación.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isConversationUrl, loginAndPickChat } from "../chat/browser.js";
import { disconnectChat, loadChatConfig, loadChatPreferences, saveChatConfig, saveChatTemplates, type ChatConfig } from "../chat/config.js";
import { PROBE_WINDOW, readConversation, sendMessage } from "../chat/conversation.js";
import { DEFAULT_CHAT_TEMPLATES, deliveredOn, myOpenTasks, renderDayMessage } from "../chat/dayMessages.js";
import { jsonHash } from "../security/hash.js";
import { linkyDataDir } from "../security/paths.js";
import { reconcileChatSends } from "../chat/reconcile.js";
import { chatWebhook, postToSpace, signed } from "../chat/webhook.js";
import { browserForbidden } from "../browser/shared.js";
import { appendSentLog, isUncertain, loadSentLog, updateSentEntry } from "../chat/sentLog.js";
import { readJsonFile, writePrivateJson } from "../storage/jsonFile.js";
import { resolveAzureAccess } from "./azureCmd.js";
import { dateArg, type Argv } from "./args.js";
import { LinkyError, printJson, printUsage } from "./output.js";
import { todayYmd } from "../planning/dates.js";

export type ChatDraft = {
  text: string;
  targetUrl: string;
  createdAt: string;
  snapshotHash: string;
  /** Destino distinto del chat de reporte, elegido explícitamente con --to (también va en el hash). */
  explicitTarget?: boolean;
};
export function chatDraftHash(text: string, targetUrl: string): string {
  return jsonHash({ text, targetUrl });
}

async function requireTarget(dataDir?: string): Promise<ChatConfig> {
  const space = chatWebhook();
  if (space) {
    const prefs = await loadChatPreferences(dataDir);
    return { version: 1, maxChars: 600, ...prefs, target: { url: space.space, title: space.title, confirmedAt: "" } };
  }
  if (browserForbidden()) throw new LinkyError("Google Chat no está conectado: pega el enlace del espacio en Conectores › Google Chat.");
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
    const prev = await loadChatPreferences(dataDir);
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

  if (sub === "disconnect") {
    await disconnectChat(dataDir);
    printJson({ ok: true, mensaje: "Chat de reporte desconectado: Linky deja de leerlo y de escribir en él. El formato de los mensajes se conserva." });
    return;
  }

  if (sub === "status") {
    printJson({ config: chatWebhook() ? await requireTarget(dataDir) : await loadChatConfig(dataDir) });
    return;
  }

  if (sub === "read") {
    const cfg = await requireTarget(dataDir);
    if (chatWebhook()) throw new LinkyError("Con el enlace del espacio Linky solo puede enviar mensajes, no leerlos.");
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
      await (chatWebhook() ? saveChatTemplates(templates, dataDir) : saveChatConfig({ ...cfg, templates }, dataDir));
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
    const space = chatWebhook();
    if (to && space) throw new LinkyError("Con el enlace del espacio Linky solo escribe en ese espacio. Para hablarle a una persona, usa Mensajes.");
    if (space) text = signed(space, text);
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
    // Incierto: nunca se reintenta a ciegas; se concilia leyendo el chat. not_sent: se envía con esta aprobación.
    if (prev && isUncertain(prev)) {
      throw new LinkyError("El envío anterior de este mensaje quedó incierto: concílialo antes (lee el chat, no publica).", `npm run linky -- chat reconcile --id ${draft.snapshotHash}`);
    }
    if (prev?.status === "sent" && !a.has("--resend")) throw new Error("Este mensaje ya se envió. No se duplica (--resend solo si la persona pide repetirlo).");
    // Incierto hasta verificarlo, con destino y texto para poder conciliarlo si el envío se corta a mitad.
    const sentAt = new Date().toISOString();
    await appendSentLog({ snapshotHash: draft.snapshotHash, status: "unknown", at: sentAt, targetUrl: draft.targetUrl, text: draft.text }, dataDir);
    const space = chatWebhook();
    if (space) {
      const r = await postToSpace(space.url, draft.text);
      if (r.estado !== "incierto") await appendSentLog({ snapshotHash: draft.snapshotHash, status: r.estado === "enviado" ? "sent" : "not_sent", at: new Date().toISOString(), targetUrl: draft.targetUrl }, dataDir);
      printJson({
        ok: r.estado === "enviado",
        verified: r.estado === "enviado",
        ...(r.estado === "enviado" ? { mensaje: `Enviado a ${space.title}.` } : { error: r.motivo }),
        ...(r.estado === "incierto" ? { siguiente: "Mira el espacio y di si el mensaje está (chat reconcile --seen yes | no). No lo repitas antes." } : {}),
      });
      if (r.estado !== "enviado") process.exitCode = 1;
      return;
    }
    const result = await sendMessage(draft.targetUrl, draft.text, {
      dataDir,
      onBaseline: (matchesBefore) => updateSentEntry(draft.snapshotHash, { matchesBefore }, dataDir),
    });
    if (result.verified) await appendSentLog({ snapshotHash: draft.snapshotHash, status: "sent", at: new Date().toISOString(), targetUrl: draft.targetUrl }, dataDir);
    printJson({
      ok: result.verified,
      verified: result.verified,
      lastMessages: result.lastMessages,
      ...(result.verified ? {} : { siguiente: `npm run linky -- chat reconcile --id ${draft.snapshotHash}` }),
    });
    if (!result.verified) process.exitCode = 1;
    return;
  }

  if (sub === "reconcile") {
    const seen = a.arg("--seen");
    if (seen !== undefined) {
      // Con el enlace del espacio Linky no puede leer: la persona mira y lo dice.
      if (seen !== "yes" && seen !== "no") throw new Error("--seen yes (el mensaje está en el chat) o --seen no (no está).");
      const pending = (await loadSentLog(dataDir)).filter((e) => isUncertain(e) && (!a.arg("--id") || e.snapshotHash === a.arg("--id")));
      if (pending.length > 1) throw new Error("Hay varios envíos inciertos: indica cuál con --id.");
      for (const e of pending) await appendSentLog({ snapshotHash: e.snapshotHash, status: seen === "yes" ? "sent" : "not_sent", at: new Date().toISOString(), targetUrl: e.targetUrl }, dataDir);
      printJson({ ok: true, conciliados: pending.map((e) => ({ id: e.snapshotHash, estado: seen === "yes" ? "sent" : "not_sent" })) });
      return;
    }
    if (chatWebhook()) {
      const pending = (await loadSentLog(dataDir)).filter(isUncertain);
      printJson({ ok: !pending.length, inciertos: pending.map((e) => ({ id: e.snapshotHash, texto: e.text, enviado: e.at })), siguiente: pending.length ? "Pregúntale a la persona si ese mensaje está en el espacio y repite con seen: yes o no." : undefined });
      return;
    }
    // Lee cada chat de destino como `chat read` (sin quitar repetidos); no publica nada.
    const r = await reconcileChatSends({
      id: a.arg("--id"),
      draftFile: a.arg("--draft") ?? path.join(linkyDataDir(dataDir), "last-chat-draft.json"),
      dataDir,
      read: (url) => readConversation(url, { limit: PROBE_WINDOW, dedupe: false, dataDir }),
    });
    const noSent = r.conciliados.filter((c) => c.estado === "not_sent");
    printJson({
      ...r,
      ...(r.conciliados.length || r.inciertos.length ? {} : { mensaje: "No hay envíos inciertos a Google Chat." }),
      siguiente: r.inciertos[0]?.siguiente ?? (noSent.length ? "No se publicó: si la persona lo quiere, chat draft y chat send con su aprobación." : undefined),
    });
    if (!r.ok) process.exitCode = 1;
    return;
  }

  printUsage(`linky chat <login|disconnect|status|read|template|draft|send|reconcile>   (opcional: solo si el área reporta en Google Chat)
  login    [--channel chrome|msedge]   navegador visible: inicias sesión en Google, abres el chat de reporte y cierras la ventana
  disconnect   olvida el chat de reporte (conserva el formato de los mensajes)
  status   chat configurado y plantillas
  read     [--limit 15]   últimos mensajes del chat (formato/estilo, verificación)
  template [--inicio "<texto>"] [--cierre "<texto>"] [--item "<línea>"] [--vacio "<texto>"]   formato del área (sin argumentos lo muestra)
  draft    --inicio | --cierre [--date] [--org] (desde Azure) o --text/--file [--to <url chat>]   prepara el mensaje y su hash
  send     [--draft <archivo>] --approve --snapshot <hash> [--resend]   publica (headless) y verifica; --resend repite uno ya enviado
  reconcile [--id <hash>] [--draft <archivo>] [--seen yes|no]   envíos inciertos: lee el chat y los marca sent o not_sent (no publica)`, sub);
}
