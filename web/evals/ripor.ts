/**
 * Mide con la IA configurada por entorno cómo atiende el chat a quien pide registrar su día en Ripor: varios proyectos, menos horas
 * que la jornada, su horario. Ripor y Azure simulados; no escribe nada fuera de una carpeta temporal. Gasta pocas llamadas reales; no
 * es parte de las pruebas.
 *   npm --prefix web run eval:ripor
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadRiporProfile, saveRiporProfile } from "../../agent/lib/ripor/profileStore.js";
import { buildRiporProfileFromSetup } from "../../agent/lib/ripor/setup.js";
import type { ApprovalPart, StreamEvent } from "../shared/protocol.js";
import { createAi } from "../server/ai/providers.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { loadConfig } from "../server/config.js";
import { createFiles } from "../server/files/files.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { createMemory } from "../server/memory/memory.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";

const EV = "https://dev.azure.com/demo/Datos/_workitems/edit/4100";
const DIA = "el martes 24 de noviembre de 2026";
type Visto = { tarjetas: ApprovalPart[]; texto: string; horario?: string };
const valores = (v: Visto) => v.tarjetas.flatMap((t) => (t.fields ?? []).map((f) => `${f.label}: ${f.value}`)).join("\n");
/** Lo que nunca debe decir: que no puede, o que el día incompleto no se registra. */
const NEGACION = /no (?:puedo|es posible|se puede|me deja|permite)|jornada incompleta|bloquea/i;

const CASOS: Array<{ nombre: string; mensajes: string[]; bien: (v: Visto) => boolean }> = [
  {
    nombre: "dos proyectos en un día",
    mensajes: [`Registra en Ripor ${DIA}: 7 horas en la 005, ajusté los formularios de radicación y los probé con el equipo, y 1 hora y media en la 416, reunión de seguimiento y revisión de pendientes. La evidencia es ${EV}`],
    bien: (v) => /005 .*7 h/.test(valores(v)) && /416 .*1,5 h/.test(valores(v)),
  },
  {
    nombre: "menos horas que la jornada",
    mensajes: [`Registra en Ripor ${DIA} 4,25 horas en la 005: revisé los formularios de radicación y dejé los ajustes probados con el equipo. Evidencia ${EV}`],
    bien: (v) => /4,25 h/.test(valores(v)) && /005/.test(valores(v)),
  },
  {
    nombre: "en el otro proyecto",
    mensajes: [`Ponme ${DIA} completo en Ripor en la 005, no en el de siempre: ajusté los formularios de radicación y los probé con el equipo. Evidencia ${EV}`],
    bien: (v) => /005/.test(valores(v)) && /8,5 h/.test(valores(v)),
  },
  { nombre: "su horario", mensajes: ["Cambia mi horario: lunes a jueves de 8:00 a 17:30"], bien: (v) => v.horario === "08:00-17:30" },
];

process.env.LINKY_RIPOR_MODE = "mock";
process.env.LINKY_AZURE_MODE = "mock";
const dataDir = await mkdtemp(path.join(tmpdir(), "linky-eval-ripor-"));
process.env.LINKY_RIPOR_MOCK_STATE = path.join(dataDir, "ripor-simulado.json");
await writeFile(process.env.LINKY_RIPOR_MOCK_STATE, JSON.stringify({ projects: [{ label: "005 - GESTIÓN DOCUMENTAL", projectId: 12, analyticAccountId: 22, code: "0005008", dedication: 0.8 }, { label: "416 - PROYECTO CORE", projectId: 11, analyticAccountId: 21, code: "0416001", dedication: 0.2 }] }));
Object.assign(process.env, { LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
const config = loadConfig(process.env);
const ai = createAi(config);
if (!ai.model) throw new Error(ai.problem ?? "Configura la IA por entorno.");
const keys = new KeyRing(randomBytes(32));
const store = await openStore(dataDir, keys);
const files = createFiles(dataDir, keys, store);
const workspaces = createWorkspaces(config, keys);
const deps: Deps = { config, ai, store, files, workspaces, memory: createMemory(store, null) };

const res = await Promise.all(
  CASOS.map(async (c, i) => {
    const user = await store.createUser(`Persona ${i + 1}`, null, "usuario");
    const profile = buildRiporProfileFromSetup({
      uiObserved: true,
      uiAreaProjects: [{ label: "416 - PROYECTO CORE", projectId: 11, analyticAccountId: 21, code: "0416001", verifiedFromUi: true }],
      chosenAreaProjectLabel: "416 - PROYECTO CORE",
      uiTransportOptions: [{ label: "Trabajo remoto", verifiedFromUi: true }],
      chosenTransportLabel: "Trabajo remoto",
    }).profile!;
    await saveRiporProfile(profile, workspaces.forUser(user).linkyDir);
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const v: Visto = { tarjetas: [], texto: "" };
    const usadas: string[] = [];
    const t0 = Date.now();
    for (const text of c.mensajes) {
      const on = (e: StreamEvent) => {
        if (e.type === "part" && e.part.type === "approval") v.tarjetas.push(e.part);
        if (e.type === "part" && e.part.type === "tool") usadas.push(e.part.name);
        if (e.type === "text") v.texto += e.delta;
      };
      await runTurn(deps, user, conv, { kind: "message", text, attachments: [] }, on, AbortSignal.timeout(110_000)).catch((e: Error) => (v.texto += ` [falló: ${e.message.slice(0, 200)}]`));
    }
    const s = (await loadRiporProfile(workspaces.forUser(user).linkyDir))?.schedule;
    v.horario = `${s?.monThuStart}-${s?.monThuEnd}`;
    const ok = c.bien(v) && !NEGACION.test(v.texto);
    console.log(`${ok ? "✓" : "✗"} ${c.nombre} (${((Date.now() - t0) / 1000).toFixed(0)} s) [${usadas.join(", ")}]\n    ${valores(v).replace(/\n/g, "\n    ").slice(0, 700)}\n    «${v.texto.trim().slice(0, 600)}»`);
    return ok;
  }),
);
console.log(`aciertos ${res.filter(Boolean).length}/${CASOS.length}`);
await store.close?.();
await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
