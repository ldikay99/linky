/**
 * Google Calendar: reuniones del día como evidencia (Meet, adjuntos de Drive, enlaces), festivos y descarga
 * de adjuntos (fotos, notas/transcripciones en PDF, chat) para adjuntarlos en Azure.
 */
import { attachmentKind, downloadMeetingAttachments, type AttachmentKind } from "../calendar/download.js";
import { readCalendarDay } from "../calendar/export.js";
import { addMeetingRule, loadMeetingRules } from "../calendar/meetings.js";
import { dateArg, type Argv } from "./args.js";
import { printJson } from "./output.js";

/** `--day-view`: leer la vista del día sin intentar la exportación. */
const modeOf = (a: Argv) => (a.has("--day-view") ? ("vista" as const) : ("auto" as const));

export async function runCalendarCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "confirm" || sub === "ignore") {
    const title = a.arg("--title");
    if (!title) throw new Error(`calendar ${sub} --title "<texto del título>"`);
    const rules = await addMeetingRule(sub === "confirm" ? "meetings" : "ignore", title, dataDir);
    printJson({ ok: true, reuniones: rules.meetings, ignorados: rules.ignore });
    return;
  }

  if (sub === "meetings") {
    const rules = await loadMeetingRules(dataDir);
    const day = await readCalendarDay({ dateYmd: dateArg(a), dataDir, rules, mode: modeOf(a) });
    const view = (r: boolean | null) => day.events.filter((e) => e.reunion === r).map((e) => ({ hora: `${e.start}-${e.end}`, titulo: e.title, minutos: e.minutes, respuesta: e.myResponse }));
    printJson({
      fecha: day.dateYmd,
      fuente: day.fuente,
      aviso: day.aviso,
      confirmadas: view(true),
      sinConfirmar: view(null),
      ignoradas: view(false).map((e) => e.titulo),
      siguiente: view(null).length
        ? 'Preguntar a la persona cuáles son reuniones de trabajo: calendar confirm --title "<texto>" o calendar ignore --title "<texto>"'
        : "Todo clasificado.",
    });
    return;
  }

  if (sub === "day") {
    const day = await readCalendarDay({
      dateYmd: dateArg(a),
      dataDir,
      allCalendars: a.has("--all-calendars"),
      rules: await loadMeetingRules(dataDir),
      mode: modeOf(a),
    });
    printJson(day);
    return;
  }

  if (sub === "download") {
    const dateYmd = dateArg(a);
    const day = await readCalendarDay({ dateYmd, dataDir, allCalendars: a.has("--all-calendars") });
    const filter = a.arg("--event")?.toLowerCase();
    const kinds: AttachmentKind[] = ["image", "doc", "text"];
    if (a.has("--videos")) kinds.push("video");
    if (a.has("--only-images")) kinds.splice(0, kinds.length, "image");
    const items = day.events
      .filter((e) => !filter || e.title.toLowerCase().includes(filter))
      .flatMap((e) => e.attachments.map((attachment) => ({ meeting: e.title, attachment })));
    const results = await downloadMeetingAttachments({
      dateYmd,
      items,
      kinds,
      maxBytes: a.arg("--max-mb") ? Number(a.arg("--max-mb")) * 1024 * 1024 : undefined,
      dataDir,
    });
    const skipped = items.filter((i) => !kinds.includes(attachmentKind(i.attachment)));
    printJson({
      dateYmd,
      aviso: day.aviso,
      descargados: results.filter((r) => r.path),
      errores: results.filter((r) => r.error),
      omitidos: skipped.map((s) => ({ meeting: s.meeting, title: s.attachment.title, tipo: s.attachment.mime })),
      uso: "Fotos (image/*) → evidenceImages de la actividad en Azure (se suben como adjunto). PDFs/chat → evidencia local o enlace.",
    });
    return;
  }

  console.log(`linky calendar <day|meetings|confirm|ignore|download>
  meetings [--date …] [--day-view]    reuniones confirmadas / sin confirmar / ignoradas
  confirm  --title "<texto>"          marcar como reunión de trabajo (aplica a recurrentes)
  ignore   --title "<texto>"          marcar como evento general (pausas, charlas…)
  day      [--date YYYY-MM-DD] [--all-calendars] [--day-view]
           reuniones: hora, Meet, adjuntos (fotos/notas/grabaciones), enlaces; festivos.
           --day-view lee solo la vista del día (hora, título, respuesta; sin adjuntos)
  download [--date …] [--event "<texto>"] [--only-images] [--videos] [--max-mb N]
           baja adjuntos a ~/.linky/evidence/<fecha>/ (Docs → PDF; grabaciones solo con --videos)`);
  if (sub) process.exitCode = 1;
}
