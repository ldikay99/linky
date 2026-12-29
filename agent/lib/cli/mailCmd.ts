/** Correos del día como evidencia (solo lectura). */
import { mailDay, mailWarnings } from "../mail/accounts.js";
import type { MailBox } from "../mail/gmail.js";
import { dateArg, type Argv } from "./args.js";
import { printJson, printUsage } from "./output.js";

export async function runMailCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "day") {
    const dateYmd = dateArg(a);
    const box: MailBox = a.has("--all") ? "all" : a.has("--received") ? "received" : "sent";
    const { items, fallas } = await mailDay({ dateYmd, box, dataDir });
    printJson({ dateYmd, bandeja: box, total: items.length, correos: items, ...(fallas.length ? { avisos: mailWarnings(fallas) } : {}) });
    return;
  }
  printUsage(`linky mail <day>
  day [--date YYYY-MM-DD] [--received | --all]   correos del día (por defecto los ENVIADOS): asunto, personas, hora, enlace al hilo`, sub);
}
