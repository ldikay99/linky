/**
 * Google Calendar: reuniones del día como evidencia (Meet, adjuntos de Drive, enlaces), festivos y descarga
 * de adjuntos (fotos, notas/transcripciones en PDF, chat) para adjuntarlos en Azure. `connect` guarda la dirección
 * secreta iCal para leer Calendar sin navegador.
 */
import { attachmentKind, downloadMeetingAttachments, type AttachmentKind } from "../calendar/download.js";
import { calendarDayFromIcal, readCalendarDay } from "../calendar/export.js";
import { loadGoogleExtras } from "../google/accounts.js";
import { connectExtraIcal, disconnectExtra, EXTRA_READS } from "../google/extras.js";
import { clearIcalAddress, fetchIcal, ICAL_INPUT_ENV, parseIcalAddress, saveIcalAddress } from "../calendar/ical.js";
import { addMeetingRule, loadMeetingRules, normalizeTitle } from "../calendar/meetings.js";
import { todayYmd } from "../planning/dates.js";
import { readHiddenPrompt } from "../security/hiddenInput.js";
import { openSecretStore } from "../security/secretStore.js";
import { dateArg, type Argv } from "./args.js";
import { printJson, printUsage } from "./output.js";

/** `--day-view`: leer la vista del día sin intentar la exportación. */
const modeOf = (a: Argv) => (a.has("--day-view") ? ("vista" as const) : ("auto" as const));

export async function runCalendarCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "connect") {
    const fromEnv = process.env[ICAL_INPUT_ENV]?.trim();
    delete process.env[ICAL_INPUT_ENV];
    const raw = fromEnv || (await readHiddenPrompt("Dirección secreta en formato iCal de tu Google Calendar (no se mostrará): "));
    if (a.has("--extra")) {
      const store = await openSecretStore();
      const { cuenta, eventosHoy } = await connectExtraIcal(store, raw, dataDir);
      printJson({ ok: true, cuenta, adicional: true, lee: `${EXTRA_READS.ical}, solo lectura`, eventosHoy, backend: store.backend });
      return;
    }
    const address = parseIcalAddress(raw);
    // Se lee una vez antes de guardarla: una dirección restablecida o que no es un calendario no queda conectada.
    const day = calendarDayFromIcal(await fetchIcal(address.url), address, todayYmd());
    const store = await openSecretStore();
    await saveIcalAddress(store, address.url);
    printJson({ ok: true, calendario: address.calendarId, eventosHoy: day.events.length, backend: store.backend });
    return;
  }

  if (sub === "disconnect") {
    // Con --account es siempre esa cuenta adicional; nunca borra la dirección de la principal.
    if (a.has("--account")) return printJson(await disconnectExtra(await openSecretStore(), a.arg("--account"), dataDir));
    await clearIcalAddress(await openSecretStore());
    printJson({ ok: true, mensaje: "Dirección iCal borrada. Para invalidarla del todo, restablécela en la configuración de Google Calendar." });
    return;
  }

  if (sub === "confirm" || sub === "ignore") {
    const title = a.arg("--title");
    if (!title) throw new Error(`calendar ${sub} --title "<texto del título>"`);
    const rules = await addMeetingRule(sub === "confirm" ? "meetings" : "ignore", title, dataDir);
    printJson({ ok: true, reuniones: rules.meetings, ignorados: rules.ignore });
    return;
  }

  if (sub === "meetings") {
    const rules = await loadMeetingRules(dataDir);
    const weeks = Number(a.arg("--weeks") ?? 0);
    if (!Number.isInteger(weeks) || weeks < 0 || weeks > 8) throw new Error(`--weeks inválido: ${a.arg("--weeks")} (de 1 a 8).`);
    const until = dateArg(a);
    const back = (n: number) => new Date(Date.parse(`${until}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    const day = await readCalendarDay({ dateYmd: until, dataDir, rules, mode: modeOf(a), otherDays: Array.from({ length: weeks * 7 }, (_, i) => back(i + 1)) });
    if (weeks) {
      // Cada título una sola vez, primero los que más se repiten: se clasifican de una vez todas sus ocurrencias.
      const byTitle = new Map<string, { titulo: string; veces: number; estado: string; cuentas?: string[] }>();
      for (const e of [day, ...(day.otros ?? [])].flatMap((d) => d.events)) {
        const key = normalizeTitle(e.title);
        const seen = byTitle.get(key);
        if (seen) {
          seen.veces++;
          if (e.cuentas) seen.cuentas = [...new Set([...(seen.cuentas ?? []), ...e.cuentas])];
        } else if (key) byTitle.set(key, { titulo: e.title, veces: 1, estado: e.reunion === true ? "confirmada" : e.reunion === false ? "ignorada" : "sinConfirmar", ...(e.cuentas ? { cuentas: e.cuentas } : {}) });
      }
      printJson({ desde: day.otros?.length ? back(weeks * 7) : until, hasta: until, fuente: day.fuente, aviso: day.aviso, cuentas: day.cuentas, eventos: [...byTitle.values()].sort((x, y) => y.veces - x.veces || x.titulo.localeCompare(y.titulo)) });
      return;
    }
    const view = (r: boolean | null) => day.events.filter((e) => e.reunion === r).map((e) => ({ hora: `${e.start}-${e.end}`, titulo: e.title, minutos: e.minutes, respuesta: e.myResponse, cuentas: e.cuentas }));
    printJson({
      fecha: day.dateYmd,
      fuente: day.fuente,
      aviso: day.aviso,
      cuentas: day.cuentas,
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
    // Los adjuntos viven en Drive: solo se bajan con la cuenta principal, que es la única que lo usa.
    const day = await readCalendarDay({ dateYmd, dataDir, allCalendars: a.has("--all-calendars"), soloPrincipal: true });
    const others = (await loadGoogleExtras(dataDir)).map((x) => x.email);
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
      ...(others.length ? { sinRevisar: `Los adjuntos solo se bajan de la cuenta principal; de ${others.join(", ")}, ábrelos en Google.` } : {}),
      descargados: results.filter((r) => r.path),
      errores: results.filter((r) => r.error),
      omitidos: skipped.map((s) => ({ meeting: s.meeting, title: s.attachment.title, tipo: s.attachment.mime })),
      uso: "Fotos (image/*) → evidenceImages de la actividad en Azure (se suben como adjunto). PDFs/chat → evidencia local o enlace.",
    });
    return;
  }

  printUsage(`linky calendar <day|meetings|confirm|ignore|download|connect|disconnect>
  meetings [--date …] [--day-view]    reuniones confirmadas / sin confirmar / ignoradas
  confirm  --title "<texto>"          marcar como reunión de trabajo (aplica a recurrentes)
  ignore   --title "<texto>"          marcar como evento general (pausas, charlas…)
  day      [--date YYYY-MM-DD] [--all-calendars] [--day-view]
           reuniones: hora, Meet, adjuntos (fotos/notas/grabaciones), enlaces; festivos.
           --day-view lee solo la vista del día (hora, título, respuesta; sin adjuntos)
  download [--date …] [--event "<texto>"] [--only-images] [--videos] [--max-mb N]
           baja adjuntos a ~/.linky/evidence/<fecha>/ (Docs → PDF; grabaciones solo con --videos)
  connect                             guarda la dirección secreta iCal (entrada oculta o ${ICAL_INPUT_ENV}):
                                      Calendar sin navegador cuando no hay sesión de Google
  connect --extra                     lo mismo con otra cuenta de Google, además de la principal (solo lectura)
  disconnect [--account <correo>]     borra la dirección iCal guardada, o desconecta esa cuenta adicional

  Con cuentas adicionales (google --help), cada evento trae \`cuentas\`: la misma reunión en dos calendarios sale una vez.`, sub);
}
