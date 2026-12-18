/**
 * Mantenimiento de los datos cifrados desde la terminal, con la misma configuración (variables de entorno) y la misma base
 * que el servidor. En seco por defecto: sin --si no cambia nada.
 *
 *   npm run web:mantenimiento -- ilegibles                    filas que no abren con la clave actual, por tabla y persona
 *   npm run web:mantenimiento -- ilegibles --si               respaldo y luego las borra
 *   npm run web:mantenimiento -- ilegibles --adoptar-clave    la clave original se perdió: lo mismo sin exigir que la clave
 *                                                             sea la de la base; con --si, además la deja como la de la base
 */
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { createBackup, type Target } from "./backup/backup.js";
import { KeyRing, resolveMasterKey, type MasterKey } from "./security/crypto.js";
import { attachSecretAccessLog, startSecretAccessLog, stopSecretAccessLog } from "./security/secretAccess.js";
import { openStore, type Store } from "./store/db.js";
import { MasterKeyError } from "./store/keyCheck.js";

const USO = `Uso: npm run web:mantenimiento -- ilegibles [--si] [--adoptar-clave] [--json]
  ilegibles                  lista, por tabla y persona, las filas cifradas que no abren con la clave maestra actual (no cambia nada)
  ilegibles --si             hace un respaldo y las borra
  --adoptar-clave            la clave original se perdió: no exige que la clave actual sea la de la base; con --si, borra lo
                             que no abre y deja la clave actual como la de la base
  --json                     salida en JSON`;

export type MantenimientoResult = { ok: boolean; lines: string[]; json?: unknown };
type Config = ReturnType<typeof loadConfig>;
/** Respaldo previo al borrado: devuelve su nombre. */
export type Backup = () => Promise<string>;

const ORIGIN: Record<MasterKey["source"], string> = { env: "LINKY_WEB_MASTER_KEY", file: "archivo de LINKY_WEB_MASTER_KEY_FILE", keyring: "llavero del sistema" };

/** Lógica de la herramienta, separada de la entrada y salida para probarla. */
export async function runMantenimiento(argv: string[], deps: { store: Store; source: MasterKey["source"]; backup: Backup }): Promise<MantenimientoResult> {
  const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: { si: { type: "boolean" }, "adoptar-clave": { type: "boolean" }, json: { type: "boolean" } } });
  if (positionals[0] !== "ilegibles") return { ok: false, lines: [USO] };
  const { store } = deps;
  const adopt = Boolean(values["adoptar-clave"]);

  const scan = await store.unreadableRows();
  const people = new Map((await store.listUsers()).map((u) => [u.id, u.email ? `${u.name || "(sin nombre)"} <${u.email}>` : u.name || u.id]));
  const total = scan.grupos.reduce((n, g) => n + g.filas, 0);
  const grupos = scan.grupos.map((g) => ({ tabla: g.tabla, nombre: g.nombre, persona: g.persona, quien: g.persona ? (people.get(g.persona) ?? g.persona) : "plataforma", filas: g.filas, total: g.total }));
  const lines = [`Clave maestra: ${ORIGIN[deps.source]}. Revisadas ${scan.revisadas} filas cifradas.`];
  lines.push(total ? `No abren con la clave actual: ${total} fila(s).` : "Todas abren con la clave actual: no hay nada que limpiar.");
  for (const g of grupos) lines.push(`  ${g.nombre} · ${g.quien}: ${g.filas} de ${g.total}`);
  const json: Record<string, unknown> = { revisadas: scan.revisadas, ilegibles: total, grupos, borradas: 0, respaldo: null };

  if (!values.si) {
    if (total) lines.push(`En seco: no se borró nada. Para borrarlas (antes se hace un respaldo): npm run web:mantenimiento -- ilegibles${adopt ? " --adoptar-clave" : ""} --si`);
    else if (adopt) lines.push("En seco: con --si la clave actual queda como la de la base.");
    return { ok: true, lines, json };
  }
  if (!total && !adopt) return { ok: true, lines, json };

  const nombre = await deps.backup();
  lines.push(`Respaldo previo: ${nombre}.`);
  json.respaldo = nombre;
  const borradas = await store.deleteUnreadable(scan.grupos);
  json.borradas = borradas;
  lines.push(`Borradas ${borradas} fila(s).${borradas < total ? ` ${total - borradas} cambiaron mientras tanto y se dejaron.` : ""} Los archivos de adjuntos sin registro los retira el mantenimiento de la web.`);
  if (adopt) {
    await store.writeKeyWitness();
    lines.push("La clave actual queda como la clave maestra de la base. Guarda una copia aparte.");
  }
  return { ok: true, lines, json };
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes("-h") || argv.includes("--help")) {
    process.stdout.write(`${USO}\n`);
    process.exitCode = argv.length ? 0 : 1;
    return;
  }
  startSecretAccessLog();
  const config: Config = loadConfig();
  const master = await resolveMasterKey(config.masterKey, config.masterKeySource);
  if (master.save) {
    await stopSecretAccessLog();
    throw new Error("No llegó la clave maestra (ni LINKY_WEB_MASTER_KEY_FILE, ni LINKY_WEB_MASTER_KEY, ni el llavero del sistema): sin ella no hay con qué abrir los datos. Indícala y vuelve a intentarlo.");
  }
  // Sin --adoptar-clave la clave debe ser la de la base: con otra, todo saldría como ilegible.
  const adopt = argv.includes("--adoptar-clave");
  const store = await openStore(config.dataDir, new KeyRing(master.key), config.database, adopt ? undefined : master);
  try {
    await attachSecretAccessLog(store);
    const target: Target = config.database ? { kind: "postgres", dataDir: config.dataDir, database: config.database } : { kind: "sqlite", dataDir: config.dataDir };
    const backup: Backup = async () => (await createBackup(target, { dir: config.respaldo.dir, retain: config.respaldo.retain })).nombre;
    const r = await runMantenimiento(argv, { store, source: master.source, backup });
    if (argv.includes("--json") && r.json) process.stdout.write(`${JSON.stringify(r.json, null, 2)}\n`);
    else (r.ok ? process.stdout : process.stderr).write(`${r.lines.join("\n")}\n`);
    process.exitCode = r.ok ? 0 : 1;
  } finally {
    await stopSecretAccessLog();
    await store.close();
  }
}

if (process.argv[1] && /mantenimiento\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => {
    const hint = e instanceof MasterKeyError ? "\nSi la clave original se perdió para siempre: npm run web:mantenimiento -- ilegibles --adoptar-clave (en seco; con --si borra lo que no abre)." : "";
    process.stderr.write(`No se pudo completar: ${(e as Error).message}${hint}\n`);
    process.exit(1);
  });
}
