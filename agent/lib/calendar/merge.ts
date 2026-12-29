/**
 * El día de la cuenta principal junto con el de las cuentas de Google adicionales. La misma reunión en dos calendarios cuenta UNA vez:
 * se reconoce por el identificador del evento y su hora de inicio, no por el título (contarla dos veces inflaría las horas de Azure
 * y Ripor). Dos reuniones distintas a la misma hora siguen siendo dos.
 */
import type { ExtraFailure } from "../google/accounts.js";
import type { CalendarDay } from "./export.js";
import { zonedToUtc } from "./ics.js";

type Event = CalendarDay["events"][number];

/** Hora de inicio con la que se compara: la del evento o, en la vista del día, la que muestra. */
function startOf(e: Event, day: CalendarDay): number {
  if (e.ref?.at !== undefined) return e.ref.at;
  const [y, m, d] = day.dateYmd.split("-").map(Number);
  const [h, mi] = e.allDay ? [0, 0] : e.start.split(":").map(Number);
  return zonedToUtc(y, m, d, h, mi, 0, day.timeZone);
}

const slot = (e: Event) => `${e.title.trim().toLowerCase()}|${e.start}|${e.end}`;

function sameEvent(a: Event, dayA: CalendarDay, b: Event, dayB: CalendarDay): boolean {
  // Sin identificador (la vista del día no siempre lo trae) solo es la misma si coinciden título, inicio y fin.
  if (!a.ref || !b.ref) return slot(a) === slot(b);
  // El de todo el día no trae hora que comparar.
  return a.ref.uid === b.ref.uid && a.allDay === b.allDay && (a.allDay || startOf(a, dayA) === startOf(b, dayB));
}

/** Lo que sale de Linky: sin el identificador con que se comparan los eventos. */
export function publicDay(day: CalendarDay): CalendarDay {
  return {
    ...day,
    events: day.events.map(({ ref: _ref, ...e }) => e),
    ...(day.otros ? { otros: day.otros.map(publicDay) } : {}),
  };
}

export type ExtraDay = { cuenta: string; day: CalendarDay };

/** Un solo día con los eventos de todas las cuentas; cada uno dice de cuáles viene. */
function mergeOne(main: CalendarDay, cuenta: string, extras: ExtraDay[]): CalendarDay {
  type Row = { e: Event; day: CalendarDay };
  const rows: Row[] = main.events.map((e) => ({ e: { ...e, cuentas: [cuenta] }, day: main }));
  for (const x of extras) {
    // Se compara solo contra las otras cuentas: lo que un mismo calendario trae dos veces se deja como viene.
    const before = rows.slice();
    for (const e of x.day.events) {
      const twin = before.find((r) => sameEvent(r.e, r.day, e, x.day));
      if (!twin) rows.push({ e: { ...e, cuentas: [x.cuenta] }, day: x.day });
      else if (!twin.e.cuentas!.includes(x.cuenta)) twin.e.cuentas!.push(x.cuenta);
    }
  }
  const order = (r: Row) => (r.e.allDay ? -Infinity : startOf(r.e, r.day));
  // Festivos y jornada: solo los de la cuenta principal; el calendario de otra empresa puede traer los de otro país.
  return { ...main, events: rows.sort((a, b) => (order(a) === order(b) ? 0 : order(a) - order(b))).map((r) => r.e) };
}

/** Une los días pedidos. Lo que una cuenta adicional no dejó leer queda en `cuentas` y en `aviso`: nunca pasa por un día sin reuniones. */
export function mergeCalendarDays(main: CalendarDay, extras: ExtraDay[], failed: ExtraFailure[], mainAccount?: string): CalendarDay {
  const cuenta = main.account ?? mainAccount ?? "cuenta principal";
  const dates = [...new Set([main, ...extras.map((x) => x.day)].flatMap((d) => (d.otros ?? []).map((o) => o.dateYmd)))].sort().reverse();
  const empty = (dateYmd: string): CalendarDay => ({ ...main, dateYmd, events: [], holidays: [], otros: undefined, aviso: undefined });
  const otros = dates.map((ymd) =>
    mergeOne(
      main.otros?.find((o) => o.dateYmd === ymd) ?? empty(ymd),
      cuenta,
      extras.flatMap((x) => x.day.otros?.filter((o) => o.dateYmd === ymd).map((day) => ({ cuenta: x.cuenta, day })) ?? []),
    ),
  );
  // La vista del día trae solo el día pedido: lo que falta de los demás se dice, no pasa por días sin reuniones.
  const read = [{ cuenta, principal: true as const, day: main }, ...extras].map(({ day, ...x }) => {
    const missing = dates.filter((ymd) => !day.otros?.some((o) => o.dateYmd === ymd)).length;
    return { ...x, ok: true, ...(missing ? { motivo: `de ${x.cuenta} no se leyeron ${missing} de los ${dates.length + 1} días: sus reuniones de esos días faltan aquí` } : {}) };
  });
  const avisos = [
    main.aviso,
    ...extras.filter((x) => x.day.aviso).map((x) => `${x.cuenta}: ${x.day.aviso}`),
    ...read.flatMap((x) => (x.motivo ? [`${x.motivo[0].toUpperCase()}${x.motivo.slice(1)}.`] : [])),
    ...failed.map((f) => `No se leyó el calendario de ${f.cuenta}: ${f.motivo}. Sus reuniones faltan aquí.`),
  ].filter(Boolean);
  return {
    ...mergeOne(main, cuenta, extras),
    ...(otros.length ? { otros } : {}),
    ...(avisos.length ? { aviso: avisos.join(" ") } : {}),
    cuentas: [...read, ...failed.map((f) => ({ cuenta: f.cuenta, ok: false, motivo: f.motivo }))],
  };
}
