/**
 * Respaldos de la web desde la terminal del servidor:
 *   npm run web:respaldos -- lista
 *   npm run web:respaldos -- ahora
 *   npm run web:respaldos -- probar [--desde <respaldo>]
 *   npm run web:respaldos -- restaurar --desde <respaldo> --destino <carpeta de datos nueva>
 * Usa las mismas variables que el servidor (LINKY_WEB_DATA_DIR, DATABASE_URL, LINKY_WEB_RESPALDO_*), sin la clave maestra:
 * respaldar y restaurar copian lo cifrado tal cual. En PostgreSQL, `restaurar` carga la base de DATABASE_URL, que debe estar vacía.
 */
import { parseArgs } from "node:util";
import { loadStorageConfig } from "./config.js";
import { BackupError, listBackups, reasonOf, resolveBackup, restoreBackup, runCycle, runTest, type Target } from "./backup/backup.js";

const HELP = `Uso: npm run web:respaldos -- <comando>
  lista                         respaldos guardados
  ahora                         respaldo y prueba de restauración ahora
  probar [--desde <respaldo>]   prueba de restauración (el último si no se indica)
  restaurar --desde <respaldo> --destino <carpeta>
                                restaura adjuntos, bóvedas y base (SQLite en la carpeta; PostgreSQL en DATABASE_URL, vacía)
Opciones: --dir <carpeta de respaldos>   --json`;

const mb = (n: number) => `${(n / 1024 / 1024).toLocaleString("es-CO", { maximumFractionDigits: 1 })} MB`;

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { desde: { type: "string" }, destino: { type: "string" }, dir: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  const cmd = positionals[0];
  if (!cmd || values.help) {
    process.stdout.write(`${HELP}\n`);
    return cmd ? 0 : 1;
  }
  const cfg = loadStorageConfig();
  const dir = values.dir ? loadStorageConfig({ ...process.env, LINKY_WEB_RESPALDO_DIR: values.dir }).respaldo.dir : cfg.respaldo.dir;
  const target: Target = cfg.database ? { kind: "postgres", dataDir: cfg.dataDir, database: cfg.database } : { kind: "sqlite", dataDir: cfg.dataDir };
  const opts = { dir, retain: cfg.respaldo.retain };
  const out = (human: string, json: unknown) => process.stdout.write(values.json ? `${JSON.stringify(json, null, 2)}\n` : `${human}\n`);
  const log = (e: unknown, what: string) => process.stderr.write(`Falló ${what}: ${(e as Error).message}${(e as Error).cause ? ` (${((e as Error).cause as Error).message})` : ""}\n`);

  if (cmd === "lista") {
    const all = await listBackups(dir);
    out(
      all.length
        ? all.map((b) => `${b.nombre}  ${b.manifest.creadoEn}  ${mb(b.bytes)}  ${b.manifest.motor}  ${b.manifest.adjuntos.archivos} adjuntos  ${Object.values(b.manifest.filas).reduce((a, n) => a + n, 0)} filas`).join("\n")
        : "No hay respaldos.",
      all.map((b) => ({ nombre: b.nombre, creadoEn: b.manifest.creadoEn, bytes: b.bytes, motor: b.manifest.motor, adjuntos: b.manifest.adjuntos.archivos, filas: b.manifest.filas })),
    );
    return 0;
  }

  if (cmd === "ahora") {
    const r = await runCycle(target, opts, log);
    const lines = [r.respaldo.ok ? `Respaldo ${r.respaldo.nombre}: ${mb(r.respaldo.bytes)}, verificado. Retirados por retención: ${r.respaldo.retirados.length}.` : `Respaldo falló: ${r.respaldo.error}`];
    if (r.prueba) lines.push(r.prueba.ok ? `Prueba de restauración correcta: ${r.prueba.filas.usuarios} usuarios, ${r.prueba.filas.conversaciones} conversaciones, ${r.prueba.filas.memorias} memorias, ${r.prueba.filas.adjuntos} adjuntos registrados (${r.prueba.filas.total} filas).` : `Prueba de restauración falló: ${r.prueba.error}`);
    out(lines.join("\n"), r);
    return r.respaldo.ok && r.prueba?.ok ? 0 : 1;
  }

  if (cmd === "probar") {
    const nombre = values.desde ? values.desde.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : undefined;
    if (values.desde && nombre && resolveBackup(dir, nombre) !== resolveBackup(dir, values.desde)) throw new BackupError("Para probar un respaldo de otra carpeta usa --dir con la carpeta que lo contiene.");
    const r = await runTest(target, opts, nombre, log);
    out(r.ok ? `Prueba de restauración correcta (${r.nombre}): ${r.filas.total} filas coinciden con el manifiesto.` : `Prueba de restauración falló: ${r.error}`, r);
    return r.ok ? 0 : 1;
  }

  if (cmd === "restaurar") {
    if (!values.desde || !values.destino) throw new BackupError("Indica --desde <respaldo> y --destino <carpeta de datos nueva>.");
    const r = await restoreBackup({ ...target, dataDir: values.destino } as Target, resolveBackup(dir, values.desde), values.destino);
    out(
      `Restaurado en el destino: ${r.filas.total} filas (${r.filas.usuarios} usuarios, ${r.filas.conversaciones} conversaciones, ${r.filas.memorias} memorias), ${r.adjuntos} adjuntos y ${r.boveda} bóvedas. Verificado contra el manifiesto.\nArranca Linky con LINKY_WEB_DATA_DIR apuntando al destino y la MISMA clave maestra.`,
      r,
    );
    return 0;
  }

  process.stdout.write(`${HELP}\n`);
  return 1;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`${e instanceof BackupError ? e.message : `${reasonOf(e)} ${(e as Error).message}`}\n`);
    process.exit(1);
  },
);
