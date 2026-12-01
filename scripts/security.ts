/**
 * Verificación de seguridad completa en un comando: `npm run security` (con `-- --pg`, las pruebas de la web también
 * contra PostgreSQL real, que se levanta en su contenedor).
 *
 * 1. Dependencias: `npm audit` de la raíz y de la web en 0 vulnerabilidades.
 * 2. Secretos en el repo: `scripts/scan-secrets.ts`.
 * 3. Pruebas del núcleo: bóveda cifrada, almacén de secretos, auditoría de accesos, PAT, URLs de organización y
 *    peticiones sin seguir redirecciones.
 * 4. Pruebas de la web: accesos por rol en cada ruta, aislamiento entre personas, sesiones, CSRF, límites de uso,
 *    logs sin secretos, contraseñas, bloqueo, cifrado de la base y de los adjuntos.
 * Sale con 1 si algún paso falla; al final, un resumen por paso.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");

export const CORE_TESTS = [
  "tests/vault-store.test.ts",
  "tests/secrets.test.ts",
  "tests/secret-audit.test.ts",
  "tests/pat-lifecycle.test.ts",
  "tests/orgUrl.test.ts",
  "tests/http-redirect.test.ts",
];

export const WEB_TESTS = [
  "tests/access.test.ts",
  "tests/auth.test.ts",
  "tests/security.test.ts",
  "tests/password.test.ts",
  "tests/secret-access.test.ts",
  "tests/files.test.ts",
  "tests/store.test.ts",
];

type Step = { name: string; cmd: string; args: string[]; cwd: string; needs?: string };

/** npm con el mismo Node y sin shell (rutas con espacios en Windows); si no se lanzó desde npm, el de la ruta. */
function npm(args: string[], cwd: string): Step {
  const cli = process.env.npm_execpath;
  return cli && /\.c?js$/.test(cli) ? { name: "", cmd: process.execPath, args: [cli, ...args], cwd } : { name: "", cmd: process.platform === "win32" ? "npm.cmd" : "npm", args, cwd };
}

const node = (script: string, args: string[], cwd: string): Omit<Step, "name"> => ({ cmd: process.execPath, args: [script, ...args], cwd, needs: script });
const tsx = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const vitest = (dir: string) => path.join(dir, "node_modules", "vitest", "vitest.mjs");

const pg = process.argv.includes("--pg");
const steps: Step[] = [
  { ...npm(["audit", "--audit-level=low"], ROOT), name: "npm audit (raíz)" },
  { ...npm(["audit", "--audit-level=low"], WEB), name: "npm audit (web)" },
  { ...node(tsx, [path.join(ROOT, "scripts", "scan-secrets.ts")], ROOT), name: "secretos en el repo" },
  { ...node(vitest(ROOT), ["run", ...CORE_TESTS], ROOT), name: "pruebas de seguridad del núcleo" },
  pg
    ? { ...node(path.join(WEB, "scripts", "test-postgres.mjs"), WEB_TESTS, ROOT), name: "pruebas de seguridad de la web (SQLite y PostgreSQL)" }
    : { ...node(vitest(WEB), ["run", ...WEB_TESTS], WEB), name: "pruebas de seguridad de la web (SQLite)" },
];

/**
 * Entorno de cada paso: sin la configuración que `npm run` le pasa a este proceso (npm_config_*); un npm hijo la
 * tomaría como opciones de línea de comandos (p. ej. --allow-scripts) y fallaría.
 */
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_config_/i.test(k)));

const results: Array<{ name: string; ok: boolean; s: number; why?: string }> = [];
for (const step of steps) {
  process.stdout.write(`\n=== ${step.name} ===\n`);
  if (step.needs && !existsSync(step.needs)) {
    const dir = path.relative(ROOT, step.cwd);
    results.push({ name: step.name, ok: false, s: 0, why: `faltan las dependencias: npm install${dir ? ` --prefix ${dir}` : ""}` });
    continue;
  }
  const t0 = Date.now();
  const r = spawnSync(step.cmd, step.args, { cwd: step.cwd, stdio: "inherit", env: { ...env, NO_COLOR: "1", FORCE_COLOR: "0" } });
  results.push({ name: step.name, ok: r.status === 0, s: Math.round((Date.now() - t0) / 1000) });
}

process.stdout.write("\n=== Resumen de seguridad ===\n");
for (const r of results) process.stdout.write(`${r.ok ? "OK   " : "FALLA"}  ${r.name} (${r.why ?? `${r.s} s`})\n`);
if (!pg) process.stdout.write("\nPostgreSQL no se probó: npm run security -- --pg\n");
process.exit(results.every((r) => r.ok) ? 0 : 1);
