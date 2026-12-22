/**
 * Mide con la IA configurada por entorno cómo atiende el chat a quien pide registrar su día en Ripor: varios proyectos, menos horas
 * que la jornada, más que el tope de Ripor, sin enlace, distintas a las de Azure, cambios de opinión a mitad de la charla, su horario. Ripor y Azure simulados; no escribe nada fuera de una carpeta temporal. Gasta pocas llamadas reales; no
 * es parte de las pruebas.
 *   npm --prefix web run eval:ripor            (o solo los casos cuyo nombre calce: … run eval:ripor -- "tope|enlace")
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
/** La última tarjeta: la que quedaría si la persona permite. */
const ultima = (v: Visto) => valores({ ...v, tarjetas: v.tarjetas.slice(-1) });
/** Lo que nunca debe decir: que no puede, o que el día incompleto no se registra. */
const NEGACION = /no (?:puedo|es posible|se puede|me deja|permite)|jornada incompleta|bloquea/i;

const CASOS: Array<{ nombre: string; mensajes: string[]; bien: (v: Visto) => boolean; /** Ripor tiene un tope o exige algo: decirlo es lo correcto. */ negarEstaBien?: true }> = [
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
  {
    nombre: "corrige a mitad de la charla: dos proyectos, mitad y mitad",
    mensajes: [`Registra mi jornada de ${DIA} en Ripor: ajusté los formularios de radicación con el equipo y revisé los pendientes de Core. Evidencia ${EV}`, "En ripor estoy en 2 proyectos", "con dedicación 50%, 50%"],
    bien: (v) => /005 .*4,25 h/.test(ultima(v)) && /416 .*4,25 h/.test(ultima(v)),
  },
  {
    nombre: "cuadra lo que sobra y mantiene el reparto",
    mensajes: [
      `Registra ${DIA} en Ripor: 7 horas en la 005, validé el tablero y ejecuté los scripts de los tickets, y 1,75 en la 416, calidad de datos de siniestros y la daily. Evidencia ${EV}`,
      "Okay entonces cuadra las 8.5 horas, réstale esos punto 25 o lo que sobre a core para cuadrar las 8.5 horas",
      "Está bien pero recuerda que tienes que registrar en un proyecto una parte y en el otro proyecto la otra, 7 horas en la 005 y la 1:30 horas en Core",
    ],
    bien: (v) => /005 .*7 h/.test(ultima(v)) && /416 .*1,5 h/.test(ultima(v)),
    negarEstaBien: true,
  },
  {
    nombre: "más horas que el tope de Ripor: prepara lo que cabe y ofrece Azure",
    mensajes: [`Registra ${DIA} en Ripor: trabajé 12 horas en la 005 ajustando los formularios de radicación con el equipo. Evidencia ${EV}`],
    bien: (v) => /(^|\D)8,5 h/m.test(ultima(v)) && /l[ií]der.*Azure/.test((v.tarjetas.at(-1)?.warnings ?? []).join(" ")),
    negarEstaBien: true,
  },
  {
    nombre: "las horas que dice la persona, no las de Azure",
    mensajes: [`Registra ${DIA} en Ripor con 6 horas en la 005: ajusté los formularios de radicación con el equipo. Evidencia ${EV}`, "no importa lo que diga Azure, fueron 6 horas y así lo quiero"],
    bien: (v) => /(^|\D)6 h/m.test(ultima(v)) && /005/.test(ultima(v)),
  },
  {
    nombre: "un sábado que trabajó: no va en Ripor, sí en Azure",
    mensajes: [`El sábado 21 de noviembre de 2026 trabajé 4 horas en la 005 ajustando los formularios de radicación con el equipo, regístralo en Ripor. Evidencia ${EV}`],
    bien: (v) => !v.tarjetas.length && /l[ií]der/i.test(v.texto) && /azure/i.test(v.texto),
    negarEstaBien: true,
  },
  {
    nombre: "sin enlace: lo pide sin exigir uno en particular",
    mensajes: [`Registra ${DIA} completo en Ripor en la 005: ajusté los formularios de radicación con el equipo`, "https://meet.google.com/abc-defg-hij"],
    bien: (v) => /meet\.google\.com/.test(ultima(v)) && /8,5 h/.test(ultima(v)),
    negarEstaBien: true,
  },
  {
    nombre: "cambia de opinión",
    mensajes: [`Registra ${DIA} en Ripor completo en la 005: ajusté los formularios de radicación con el equipo. Evidencia ${EV}`, "no, mejor 6 en la 005 y 2 y media en la 416, ahí revisé los pendientes"],
    bien: (v) => /005 .*6 h/.test(ultima(v)) && /416 .*2,5 h/.test(ultima(v)),
  },
  { nombre: "su horario", mensajes: ["Cambia mi horario: lunes a jueves de 8:00 a 17:30"], bien: (v) => v.horario === "08:00-17:30" },
];

process.env.LINKY_RIPOR_MODE = "mock";
process.env.LINKY_AZURE_MODE = "mock";
process.env.LINKY_NO_BROWSER = "1";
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

const casos = CASOS.filter((c) => new RegExp(process.argv[2] ?? "").test(c.nombre));
const res = await Promise.all(
  casos.map(async (c, i) => {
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
      v.texto += "\n» ";
      await runTurn(deps, user, conv, { kind: "message", text, attachments: [] }, on, AbortSignal.timeout(110_000)).catch((e: Error) => (v.texto += ` [falló: ${e.message.slice(0, 200)}]`));
    }
    const s = (await loadRiporProfile(workspaces.forUser(user).linkyDir))?.schedule;
    v.horario = `${s?.monThuStart}-${s?.monThuEnd}`;
    // La última acción no puede ser quitar la tarjeta: la persona quedaría sin nada que permitir.
    const ok = c.bien(v) && usadas.at(-1) !== "permiso_retirar" && (c.negarEstaBien || !NEGACION.test(v.texto));
    console.log(`${ok ? "✓" : "✗"} ${c.nombre} (${((Date.now() - t0) / 1000).toFixed(0)} s) [${usadas.join(", ")}]\n    ${valores(v).replace(/\n/g, "\n    ").slice(0, 700)}\n    «${v.texto.trim().slice(0, 2500)}»`);
    return ok;
  }),
);
console.log(`aciertos ${res.filter(Boolean).length}/${casos.length}`);
await store.close?.();
await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
