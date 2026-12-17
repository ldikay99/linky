/**
 * `azure hours`: propuesta de horas reales (CompletedWork) por Task del día y registro con aprobación.
 * Preview con hash; apply con journal fail-closed, revalidación y control de revisión (test /rev).
 */
import path from "node:path";
import { readDayActivity } from "../azure/activity.js";
import { createHttpAzureClient } from "../azure/client.js";
import { hoursSummary, parseFixedHours, proposeHours, type HoursProposal } from "../azure/hours.js";
import { loadAzureOrgs } from "../azure/orgs.js";
import { createAzureReader } from "../azure/http.js";
import { beginPending, getJournal, isUncertainError, markCompleted, markFailed, markUnknown } from "../apply/idempotency.js";
import { GoogleReadError } from "../browser/googleRead.js";
import { readCalendarDay } from "../calendar/export.js";
import { loadMeetingRules } from "../calendar/meetings.js";
import { holidayName } from "../ripor/holidays.js";
import { loadRiporProfile } from "../ripor/profileStore.js";
import { expectedHoursForDate, isWorkday } from "../ripor/schedule.js";
import { jsonHash } from "../security/hash.js";
import { linkyDataDir } from "../security/paths.js";
import { todayYmd, ymdInTimeZone } from "../planning/dates.js";
import { workTimeZone } from "../planning/schedule.js";
import { errorLine } from "../security/redact.js";
import { readJsonFile, writePrivateJson } from "../storage/jsonFile.js";
import { resolveAzureAccess } from "./azureCmd.js";
import { devDay } from "./devCmd.js";
import { dateArg, type Argv } from "./args.js";
import { printJson } from "./output.js";

type HoursPreviewFile = { proposal: HoursProposal; organizationUrl: string; snapshotHash: string; createdAt: string };

const COMPLETED_REF = "Microsoft.VSTS.Scheduling.CompletedWork";
const START_REF = "Microsoft.VSTS.Scheduling.StartDate";

/**
 * Fecha de inicio que acompaña las horas de un día ya pasado. El informe atribuye un cambio de horas al día de su fecha de
 * inicio solo si el mismo cambio la fija (`workDayOf`); si no, al día en que se escribió. Con inicio ese día se corre un
 * minuto (Azure solo registra un campo que cambia); sin inicio, se pone ese día; con inicio en otro día no se toca
 * (`undefined`, igual que para hoy).
 */
export function startDateForPastDay(dateYmd: string, currentStart: unknown, today = todayYmd(), timeZone = workTimeZone()): string | undefined {
  if (dateYmd >= today) return undefined;
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");
  if (currentStart === undefined || currentStart === null || currentStart === "") {
    const noon = Date.parse(`${dateYmd}T12:00:00Z`);
    return iso(ymdInTimeZone(noon, timeZone) === dateYmd ? noon : Date.parse(`${dateYmd}T00:00:00Z`));
  }
  const ms = Date.parse(String(currentStart));
  if (Number.isNaN(ms) || ymdInTimeZone(ms, timeZone) !== dateYmd) return undefined;
  const later = ms + 60_000;
  return iso(ymdInTimeZone(later, timeZone) === dateYmd ? later : ms - 60_000);
}

/**
 * Aviso corto cuando no se pudo leer Calendar. En la web el arreglo es el panel Conectores; en el CLI, el comando exacto.
 * Sin Calendar las reuniones cuentan 0 h en la propuesta.
 */
export function calendarWarning(e: unknown, web: boolean): string {
  const line = errorLine(e);
  const noBrowser = /playwright-core no está instalado|no abre navegadores/i.test(line);
  const noSession = (e instanceof GoogleReadError && e.kind === "sesion") || /sesión de Google/i.test(line);
  if (web) {
    if (noBrowser || noSession) return "Sin Calendar en este servidor: no se descontaron reuniones; conéctalo en Conectores › Google.";
    return "Calendar no se pudo leer ahora: no se descontaron reuniones. Reintenta en unos minutos o revisa Conectores › Google.";
  }
  if (noBrowser) return "Sin Calendar: falta el navegador de Linky. Ejecuta `npm install` y luego `npm run linky -- google login`. Reuniones = 0.";
  if (noSession) return "Sin Calendar: no hay sesión de Google. Ejecuta `npm run linky -- google login`. Reuniones = 0.";
  return `${line} Sin Calendar, reuniones = 0.`;
}

async function applyHours(a: Argv, previewPath: string, dataDir?: string): Promise<void> {
  if (!a.has("--approve")) throw new Error("azure hours --apply requiere --approve (aprobación explícita de la persona).");
  const file = await readJsonFile<HoursPreviewFile>(a.arg("--preview") ?? previewPath);
  if (jsonHash(file.proposal) !== file.snapshotHash) throw new Error("El preview fue modificado: genera uno nuevo.");
  if (a.arg("--snapshot") !== file.snapshotHash) throw new Error("--snapshot no coincide con el preview aprobado.");
  const access = await resolveAzureAccess({ org: file.organizationUrl, dataDir });
  const results: Array<{ id: number; ok: boolean; detalle: string }> = [];
  for (const t of file.proposal.tareas) {
    const key = `hours::${file.proposal.dateYmd}::${t.id}::${t.nuevo}`;
    const prev = await getJournal(key, dataDir);
    if (prev?.status === "completed" || prev?.status === "reconciled") {
      results.push({ id: t.id, ok: true, detalle: "ya aplicado (no se duplica)" });
      continue;
    }
    if (prev?.status === "pending" || prev?.status === "unknown") {
      results.push({ id: t.id, ok: false, detalle: `escritura ${prev.status === "pending" ? "en curso o interrumpida" : "incierta"}: no se repite a ciegas. Verificar con: npm run linky -- reconcile --key "${key}"` });
      continue;
    }
    const client = createHttpAzureClient({ organizationUrl: access.organizationUrl, project: t.project, ...access.auth });
    // Revalidar: si la Task cambió desde el preview, no se pisa.
    const current = await client.getWorkItem(t.id);
    const completedNow = Number(current.fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? 0);
    if (Math.abs(completedNow - t.completadas) > 1e-9) {
      results.push({ id: t.id, ok: false, detalle: `cambió desde el preview (completadas ${completedNow} ≠ ${t.completadas}): repetir azure hours` });
      continue;
    }
    // Un día ya pasado: el mismo cambio fija el inicio en ese día para que las horas cuenten para él.
    const start = startDateForPastDay(file.proposal.dateYmd, current.fields[START_REF]);
    const pasadoOtroDia = file.proposal.dateYmd < todayYmd() && start === undefined;
    // El destino queda en el journal: `reconcile --key` lee la Task y decide si la escritura incierta llegó.
    const target = { workItemId: t.id, fields: { [COMPLETED_REF]: t.nuevo, ...(start ? { [START_REF]: start } : {}) } };
    await beginPending({ key, action: "hours", previewSnapshotHash: file.snapshotHash, target, dataDir });
    try {
      await client.updateWorkItem(
        t.id,
        Object.entries(target.fields).map(([ref, value]) => ({ op: "add" as const, path: `/fields/${ref}`, value })),
        { ifMatchRev: current.rev },
      );
      await markCompleted(key, t.id, dataDir);
      const dia = start ? ` (cuentan para ${file.proposal.dateYmd})` : pasadoOtroDia ? " (su inicio es de otro día: cuentan para el día en que se registran)" : "";
      results.push({ id: t.id, ok: true, detalle: `${t.completadas} → ${t.nuevo} h${dia}` });
    } catch (e) {
      const msg = errorLine(e);
      if (isUncertainError(e)) await markUnknown(key, msg, dataDir);
      else await markFailed(key, msg, dataDir);
      results.push({ id: t.id, ok: false, detalle: msg });
    }
  }
  printJson({ fecha: file.proposal.dateYmd, resultados: results });
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}

export async function runAzureHours(a: Argv, dataDir?: string): Promise<void> {
  const previewPath = path.join(linkyDataDir(dataDir), "last-hours-preview.json");
  if (a.has("--apply")) return applyHours(a, previewPath, dataDir);

  const dateYmd = dateArg(a);
  const access = await resolveAzureAccess({ org: a.arg("--org"), dataDir });
  const day = await readDayActivity({ organizationUrl: access.organizationUrl, auth: access.auth, dateYmd });
  const fixed = parseFixedHours(a.arg("--set"));
  const meetingsArg = a.arg("--meetings-task");
  const meetingsTaskId = meetingsArg === undefined ? undefined : Number(meetingsArg);
  if (meetingsTaskId !== undefined && !(Number.isInteger(meetingsTaskId) && meetingsTaskId > 0)) throw new Error(`--meetings-task inválido:  (ID de una Task).`);
  const ids = [
    ...new Set([
      ...day.items.filter((i) => /task|tarea|bug/i.test(i.type)).map((i) => i.id),
      ...Object.keys(fixed).map(Number),
      ...(meetingsTaskId ? [meetingsTaskId] : []),
    ]),
  ];

  // Señales de trabajo por Task: cambios de estado, comentarios y commits que la mencionan.
  const avisosExtra: string[] = [];
  const dev = await devDay(dateYmd, dataDir, { known: ids }).catch((e: unknown) => {
    avisosExtra.push(`Commits no leídos (señal de trabajo por Task): ${errorLine(e)}`);
    return undefined;
  });
  const commitRefs = new Map<number, number>();
  for (const c of dev?.commits ?? []) for (const w of c.workItems) commitRefs.set(w, (commitRefs.get(w) ?? 0) + 1);
  // Un PR que la persona abrió, revisó o fusionó también es trabajo en su Task.
  for (const p of dev?.prs ?? []) for (const w of p.workItems ?? []) commitRefs.set(w, (commitRefs.get(w) ?? 0) + 1);

  const batch = await createAzureReader(access).workItemsBatch(ids, ["System.Title", "System.TeamProject", "Microsoft.VSTS.Scheduling.CompletedWork"]);
  const tasks = batch.map((w) => {
    const act = day.items.find((i) => i.id === w.id);
    return {
      id: w.id,
      title: String(w.fields["System.Title"] ?? ""),
      project: String(w.fields["System.TeamProject"] ?? ""),
      completed: Number(w.fields["Microsoft.VSTS.Scheduling.CompletedWork"] ?? 0),
      rev: w.rev,
      activity: (act?.stateChanges.length ?? 0) + (act?.comments.length ?? 0) + (commitRefs.get(w.id) ?? 0),
    };
  });

  // Jornada (lunes a viernes, sin festivos) y reuniones CONFIRMADAS por la persona.
  const rp = await loadRiporProfile(dataDir);
  const laborable = isWorkday(dateYmd) && !holidayName(dateYmd, rp?.extraHolidays);
  const jornada = laborable ? expectedHoursForDate(dateYmd, rp?.schedule) : 0;
  let reuniones = 0;
  if (!a.has("--no-calendar")) {
    try {
      const cal = await readCalendarDay({ dateYmd, dataDir, rules: await loadMeetingRules(dataDir) });
      if (cal.aviso) avisosExtra.push(cal.aviso);
      reuniones = Math.round((cal.events.filter((e) => e.reunion === true).reduce((s, e) => s + e.minutes, 0) / 60) * 4) / 4;
      const pendientes = cal.events.filter((e) => e.reunion === null && !e.allDay);
      if (pendientes.length) avisosExtra.push(`${pendientes.length} evento(s) sin confirmar no cuentan como reunión: calendar meetings --date ${dateYmd}`);
    } catch (e) {
      avisosExtra.push(calendarWarning(e, process.env.LINKY_SECRET_ACTOR === "web"));
    }
  }

  // La jornada es del día completo: sumar lo ya registrado en las OTRAS organizaciones conectadas.
  let otrasOrgs = 0;
  for (const o of (await loadAzureOrgs(dataDir)).orgs) {
    if (o.organizationUrl === access.organizationUrl) continue;
    try {
      const other = await resolveAzureAccess({ org: o.organizationUrl, dataDir });
      const h = (await readDayActivity({ organizationUrl: other.organizationUrl, auth: other.auth, dateYmd })).completedWorkHours;
      if (h > 0) {
        otrasOrgs += h;
        avisosExtra.push(`${h} h ya registradas ese día en ${o.organizationUrl} cuentan para la jornada.`);
      }
    } catch (e) {
      avisosExtra.push(`No se pudo leer ${o.organizationUrl} (${errorLine(e)}): sus horas no se descuentan; revisar con la persona.`);
    }
  }

  const proposal = proposeHours({ dateYmd, jornada, yaRegistradas: day.completedWorkHours + otrasOrgs, reunionesConfirmadas: reuniones, tasks, fixed, meetingsTaskId });
  proposal.avisos.push(...avisosExtra);
  if (!laborable) proposal.avisos.push("Día no laborable (fin de semana o festivo): jornada 0 h.");
  if (dateYmd < todayYmd()) proposal.avisos.push("Día ya pasado: al aplicar, las Tasks que iniciaron ese día (o sin inicio) quedan con inicio ese día para que sus horas cuenten para él.");
  const file: HoursPreviewFile = { proposal, organizationUrl: access.organizationUrl, snapshotHash: jsonHash(proposal), createdAt: new Date().toISOString() };
  await writePrivateJson(previewPath, file);
  printJson({
    ...proposal,
    snapshotHash: file.snapshotHash,
    mostrarAlUsuario: hoursSummary(proposal),
    siguiente: proposal.tareas.length
      ? `Mostrar a la persona y, con su aprobación: npm run linky -- azure hours --apply --approve --snapshot ${file.snapshotHash}`
      : "Nada que registrar.",
  });
}
