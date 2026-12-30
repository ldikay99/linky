/** Correos del día como evidencia (solo lectura). */
import { calendarOnly, mailDay, mailWarnings } from "../mail/accounts.js";
import type { MailBox } from "../mail/gmail.js";
import { dateArg, type Argv } from "./args.js";
import { printJson, printUsage } from "./output.js";

export async function runMailCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "day") {
    const dateYmd = dateArg(a);
    const box: MailBox = a.has("--all") ? "all" : a.has("--received") ? "received" : "sent";
    const [{ items, fallas }, soloCalendario] = await Promise.all([mailDay({ dateYmd, box, dataDir }), calendarOnly(dataDir)]);
    printJson({ dateYmd, bandeja: box, total: items.length, correos: items, ...(fallas.length ? { avisos: mailWarnings(fallas) } : {}), ...(soloCalendario.length ? { sinCorreos: soloCalendario, nota: "De estas cuentas solo está conectado el calendario: aquí no van sus correos." } : {}) });
    return;
  }
  printUsage(`linky mail <day>
  day [--date YYYY-MM-DD] [--received | --all]   correos del día (por defecto los ENVIADOS): asunto, personas, hora, enlace al hilo`, sub);
}
