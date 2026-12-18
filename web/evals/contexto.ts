/**
 * Mide con la IA configurada por entorno (LINKY_AI_PROVIDER, LINKY_AI_MODEL, LINKY_AI_API_KEY_FILE) si el asistente sigue el tema
 * de la conversación y aplica los recuerdos (casos en contexto-casos.ts). Gasta pocas llamadas reales; no es parte de las pruebas.
 *   npm --prefix web run eval:contexto
 * Las herramientas corren contra un directorio vacío (sin conectores): solo se mira qué pidió el modelo y con qué parámetros.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAi } from "../server/ai/providers.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { loadConfig } from "../server/config.js";
import { createFiles } from "../server/files/files.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { createMemory } from "../server/memory/memory.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";
import { CASOS_CONTEXTO, historiaDe } from "./contexto-casos.js";

const dataDir = mkdtempSync(path.join(tmpdir(), "linky-eval-contexto-"));
const config = loadConfig({ ...process.env, LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
const ai = createAi(config);
if (!ai.model) throw new Error(ai.problem ?? "Configura la IA por entorno.");
const keys = new KeyRing(randomBytes(32));
const store = await openStore(dataDir, keys);
const files = createFiles(dataDir, keys, store);
let bien = 0;
for (const caso of CASOS_CONTEXTO) {
  const user = await store.createUser(`Persona ${bien}`, null, "usuario");
  const memory = createMemory(store, null);
  const deps: Deps = { config, ai, store, files, workspaces: createWorkspaces(config, keys), memory };
  for (const r of caso.recuerdos ?? []) await memory.remember(user.id, r);
  const adjuntos: Record<string, { id: string; mediaType: string }> = {};
  for (const t of caso.antes) if (t.adjunto) adjuntos[t.adjunto.nombre] = await files.save(user.id, t.adjunto.nombre, Buffer.from(t.adjunto.contenido));
  const conv = await store.createConversation(user.id, "Nueva conversación");
  const c = (await store.conversation(user.id, conv))!;
  const antes = historiaDe(caso, adjuntos);
  await store.saveConversation(user.id, conv, { transcript: c.transcript, history: { ...c.history, messages: antes } });
  await runTurn(deps, user, conv, { kind: "message", text: caso.pregunta, attachments: [] }, () => undefined, AbortSignal.timeout(120_000)).catch((e: Error) => console.log("  falló:", e.message.slice(0, 160)));
  const nuevos = ((await store.conversation(user.id, conv))!.history.messages as Array<{ role: string; content: unknown }>).slice(antes.length);
  const llamadas = nuevos.flatMap((m) => (m.role === "assistant" && Array.isArray(m.content) ? (m.content as Array<{ type: string; toolName?: string; input?: unknown }>).filter((p) => p.type === "tool-call") : []));
  const primera = llamadas.find((l) => l.toolName !== "herramientas_buscar");
  const e = caso.espera;
  const entrada = JSON.stringify(primera?.input ?? {});
  const ok =
    (!e.herramienta || e.herramienta.includes(primera?.toolName ?? "")) &&
    Object.entries(e.parametros ?? {}).every(([k, v]) => String((primera?.input as Record<string, unknown> | undefined)?.[k] ?? "").toLowerCase().includes(v.toLowerCase())) &&
    !(e.nunca ?? []).some((n) => llamadas.some((l) => JSON.stringify(l.input ?? {}).includes(n)));
  if (ok) bien++;
  console.log(`${ok ? "✓" : "✗"} ${caso.nombre}: ${primera?.toolName ?? "(sin herramienta)"} ${entrada}`);
}
console.log(`aciertos ${bien}/${CASOS_CONTEXTO.length}`);
