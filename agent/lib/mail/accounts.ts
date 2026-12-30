/**
 * Correos de la cuenta principal y de las cuentas de Google adicionales, cada una leída con su propia sesión. Si falla la principal,
 * falla igual que con una sola cuenta; si falla una adicional, se dice cuál y se sigue con las demás.
 */
import { extraFailure, loadGoogleExtras, readsMail, type ExtraFailure, type GoogleExtra } from "../google/accounts.js";
import { mainAccounts } from "../google/extras.js";
import { openSecretStore } from "../security/secretStore.js";
import { gmailDay, gmailSearchMessages, type MailBox, type MailItem } from "./gmail.js";

export type AccountMail = MailItem & { /** Solo con cuentas adicionales: de cuál es. */ cuenta?: string };

async function fromAll<T>(dataDir: string | undefined, read: (extra?: GoogleExtra) => Promise<T[]>): Promise<{ main: T[]; extras: Array<{ cuenta: string; items: T[] }>; fallas: ExtraFailure[] }> {
  const fallas: ExtraFailure[] = [];
  const others = loadGoogleExtras(dataDir).then((all) =>
    Promise.all(all.filter(readsMail).map((x) => read(x).then((items) => ({ cuenta: x.email, items }), (e: unknown) => (fallas.push(extraFailure(x, e)), null)))),
  );
  const [main, rest] = await Promise.allSettled([read(), others]);
  if (main.status === "rejected") throw main.reason;
  if (rest.status === "rejected") throw rest.reason;
  return { main: main.value, extras: rest.value.filter((x) => x !== null), fallas };
}

/** Los correos del día de todas las cuentas; con una sola, exactamente los de siempre. */
export async function mailDay(input: { dateYmd: string; box: MailBox; dataDir?: string }): Promise<{ items: AccountMail[]; fallas: ExtraFailure[] }> {
  const r = await fromAll(input.dataDir, (extra) => gmailDay({ ...input, ...(extra ? { extra } : {}) }));
  if (!r.extras.length && !r.fallas.length) return { items: r.main, fallas: [] };
  const cuenta = (await mainAccounts(await openSecretStore(), input.dataDir))[0] ?? "cuenta principal";
  return {
    items: [
      ...r.main.map((m) => ({ ...m, cuenta })),
      // El enlace abre la cuenta de la que es, no la primera del navegador de la persona.
      ...r.extras.flatMap((x) => x.items.map((m) => ({ ...m, ...(m.url ? { url: m.url.replace("/mail/u/0/#", `/mail/?authuser=${encodeURIComponent(x.cuenta)}#`) } : {}), cuenta: x.cuenta }))),
    ],
    fallas: r.fallas,
  };
}

/** Busca en todas las cuentas que traen correo; lo de la principal, aparte de lo de las adicionales. */
export async function mailSearch(input: { query: string; max?: number; dataDir?: string }): Promise<Record<"principal" | "adicionales", Awaited<ReturnType<typeof gmailSearchMessages>>> & { fallas: ExtraFailure[] }> {
  const r = await fromAll(input.dataDir, (extra) => gmailSearchMessages({ ...input, ...(extra ? { extra } : {}) }));
  return { principal: r.main, adicionales: r.extras.flatMap((x) => x.items), fallas: r.fallas };
}

/** Las cuentas adicionales de las que solo se lee el calendario: sus correos no están aquí, y eso no es «sin correos». */
export const calendarOnly = async (dataDir?: string): Promise<string[]> => (await loadGoogleExtras(dataDir)).filter((x) => !readsMail(x)).map((x) => x.email);

/** Los avisos de lo que no se leyó. */
export const mailWarnings = (fallas: ExtraFailure[]): string[] => fallas.map((f) => `No se leyeron los correos de ${f.cuenta}: ${f.motivo}.`);
