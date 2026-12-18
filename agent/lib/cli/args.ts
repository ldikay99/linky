/**
 * Argumentos del CLI. Cada valor se pasa como `--flag valor` o `--flag=valor`. El servidor MCP y la web usan
 * `--flag=valor`: así un valor que empieza con "--" (p. ej. un texto "--approve") nunca se lee como otra opción.
 */
import { assertYmd, dateFromWords, todayYmd } from "../planning/dates.js";

export type Argv = {
  /** Primer valor de la opción, o undefined si falta o está vacío. */
  arg(flag: string): string | undefined;
  /** ¿Está la opción? (`--flag` o `--flag=valor`). */
  has(flag: string): boolean;
  /** Todos los valores de una opción repetible. */
  all(flag: string): string[];
};

export function argvHelpers(argv: readonly string[] = process.argv): Argv {
  const values = (flag: string): string[] => {
    const out: string[] = [];
    const prefix = `${flag}=`;
    argv.forEach((token, i) => {
      if (token === flag && argv[i + 1]) out.push(argv[i + 1]);
      else if (token.startsWith(prefix) && token.length > prefix.length) out.push(token.slice(prefix.length));
    });
    return out;
  };
  return {
    arg: (flag) => values(flag)[0],
    has: (flag) => argv.some((token) => token === flag || token.startsWith(`${flag}=`)),
    all: values,
  };
}

/** `--date` validado (YYYY-MM-DD, o «ayer», «el lunes», DD/MM/YYYY…: ver dateFromWords); por defecto, hoy en la zona de la jornada. */
export function dateArg(a: Argv, now: Date = new Date()): string {
  const raw = a.arg("--date");
  if (!raw) return todayYmd(now);
  return assertYmd(dateFromWords(raw, todayYmd(now)) ?? raw, "--date");
}

/** Directorio de datos: --data-dir o LINKY_DATA_DIR (por defecto ~/.linky, ver security/paths.ts). */
export function dataDirFrom(a: Argv): string | undefined {
  return a.arg("--data-dir") ?? process.env.LINKY_DATA_DIR;
}
