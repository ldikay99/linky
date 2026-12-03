/**
 * `npm run test:regresion`: corre solo la suite de regresión de punta a punta (núcleo por CLI y MCP en tests/regresion,
 * y la web en web/tests/regresion.test.ts; Azure DevOps y Ripor simulados, sin red ni PAT) y deja un resumen legible:
 * cada escenario con ok o falla. Sale con código 1 si algo falla o si no corrió ningún escenario.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type Assertion = { ancestorTitles: string[]; title: string; status: string; duration?: number | null; failureMessages?: string[] };
type Report = { testResults: Array<{ name: string; message?: string; assertionResults: Assertion[] }> };

const SUITES = [
  { nombre: "Núcleo (CLI y MCP reales)", cwd: ROOT, vitest: path.join(ROOT, "node_modules", "vitest", "vitest.mjs") },
  { nombre: "Web (chat, API y CLI del servidor)", cwd: path.join(ROOT, "web"), vitest: path.join(ROOT, "web", "node_modules", "vitest", "vitest.mjs") },
] as const;

function run(suite: (typeof SUITES)[number], outFile: string): Promise<{ code: number | null; log: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [suite.vitest, "run", "regresion", "--reporter=json", `--outputFile=${outFile}`], { cwd: suite.cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let log = "";
    child.stdout.on("data", (d) => (log += d));
    child.stderr.on("data", (d) => (log += d));
    child.on("close", (code) => resolve({ code, log }));
  });
}

const seg = (ms: number | null | undefined) => `${Math.round((ms ?? 0) / 1000)} s`;

async function main() {
  const dir = await mkdtemp(path.join(tmpdir(), "linky-regresion-informe-"));
  try {
    process.stdout.write("Regresión de punta a punta: Azure DevOps y Ripor simulados (sin red ni PAT). Puede tardar varios minutos.\n");
    const runs = await Promise.all(
      SUITES.map(async (s, i) => {
        if (!existsSync(s.vitest)) return { s, skipped: `Faltan dependencias (${s.cwd === ROOT ? "npm install" : "npm run web:install"}).`, report: null, code: 1, log: "" };
        const out = path.join(dir, `${i}.json`);
        const r = await run(s, out);
        const report = existsSync(out) ? (JSON.parse(await readFile(out, "utf8")) as Report) : null;
        return { s, skipped: null, report, code: r.code, log: r.log };
      }),
    );

    let ok = 0;
    let falla = 0;
    const detalles: string[] = [];
    for (const r of runs) {
      process.stdout.write(`\n${r.s.nombre}\n`);
      if (r.skipped || !r.report) {
        falla++;
        process.stdout.write(`  FALLA  ${r.skipped ?? "la suite no produjo resultados"}\n`);
        if (r.log) detalles.push(r.log.trim().slice(-2000));
        continue;
      }
      const porArchivo = r.report.testResults.sort((a, b) => a.name.localeCompare(b.name));
      for (const f of porArchivo) {
        const grupos = new Map<string, Assertion[]>();
        for (const a of f.assertionResults) grupos.set(a.ancestorTitles.join(" › "), [...(grupos.get(a.ancestorTitles.join(" › ")) ?? []), a]);
        if (!f.assertionResults.length) {
          falla++;
          process.stdout.write(`  FALLA  ${path.basename(f.name)}: no corrió ningún escenario\n`);
          if (f.message) detalles.push(f.message.slice(0, 2000));
        }
        for (const [grupo, lista] of grupos) {
          process.stdout.write(`  ${grupo}\n`);
          for (const a of lista) {
            const bien = a.status === "passed";
            if (bien) ok++;
            else falla++;
            process.stdout.write(`    ${bien ? "ok   " : "FALLA"}  ${a.title} (${seg(a.duration)})\n`);
            if (!bien) detalles.push(`${grupo} › ${a.title}\n${(a.failureMessages ?? []).join("\n").slice(0, 2000)}`);
          }
        }
      }
    }
    if (detalles.length) process.stdout.write(`\nDetalle de lo que falló\n${detalles.map((d) => `\n${d}`).join("\n")}\n`);
    process.stdout.write(`\nResumen: ${ok + falla} escenarios, ${ok} ok, ${falla} con falla.\n`);
    if (falla > 0 || ok === 0) process.exitCode = 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exitCode = 1;
});
