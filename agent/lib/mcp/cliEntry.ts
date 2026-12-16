/**
 * Cómo arranca el CLI cuando lo lanzan el MCP y la web. Con tsx, cada llamada vuelve a compilar todo el TypeScript
 * antes de empezar. Aquí se compila una sola vez a un archivo (esbuild, el mismo que usa tsx) y cada llamada lo abre
 * directo, en un proceso nuevo o en uno ya caliente (warm.ts).
 * Si algún archivo de agent/ cambia, se compila de nuevo; si no se puede compilar o escribir, se usa tsx como siempre.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { errorLine } from "../security/redact.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = path.join(ROOT, "agent", "lib");
const MAIN = path.join(SRC, "cli", "main.ts");
const CACHE = path.join(ROOT, "node_modules", ".cache", "linky");
/** Partido a propósito: este archivo también se compila y no debe reemplazarse a sí mismo. */
const OWN_URL = ["import", "meta", "url"].join(".");
const viaTsx = [path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), MAIN];

/** Cambia si cambia cualquier fuente (nombre, tamaño o fecha): leerla es mucho más barato que compilar. */
function fingerprint(): string {
  const h = createHash("sha256").update(process.versions.node);
  for (const f of (readdirSync(SRC, { recursive: true }) as string[]).filter((n) => n.endsWith(".ts")).sort()) {
    const s = statSync(path.join(SRC, f));
    h.update(`${f}:${s.size}:${Math.floor(s.mtimeMs)}\n`);
  }
  return h.digest("hex").slice(0, 16);
}

async function compile(out: string): Promise<void> {
  const { build } = await import("esbuild");
  const r = await build({
    entryPoints: [MAIN],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs", // un proceso caliente lo vuelve a evaluar en cada llamada (warmHost.ts)
    target: "node24",
    packages: "external",
    logLevel: "silent",
    plugins: [
      {
        // Cada archivo conserva su propia dirección: varios ubican la raíz del repo a partir de ella.
        name: "direccion-de-cada-archivo",
        setup(b) {
          b.onLoad({ filter: /agent[\\/]lib[\\/].*\.ts$/ }, ({ path: file }) => ({
            loader: "ts",
            contents: readFileSync(file, "utf8").replaceAll(OWN_URL, JSON.stringify(pathToFileURL(file).href)),
          }));
        },
      },
    ],
  });
  await mkdir(CACHE, { recursive: true });
  // A un nombre propio y luego al definitivo: otro proceso nunca ve un archivo a medias.
  const temp = `${out}.${process.pid}.tmp`;
  await writeFile(temp, r.outputFiles[0].contents);
  await rename(temp, out);
  for (const old of await readdir(CACHE)) if (/^cli-.*\.[cm]js$/.test(old) && path.join(CACHE, old) !== out) await rm(path.join(CACHE, old), { force: true }).catch(() => undefined);
}

let ready: { key: string; at: number; args: Promise<string[]> } | null = null;
/** Revisar las fuentes cuesta unos milisegundos con el servidor detenido: no se repite en cada llamada. */
const RECHECK_MS = 2_000;

/** Argumentos de node para arrancar el CLI (antes de los del comando). */
export function cliEntry(): Promise<string[]> {
  if (ready && Date.now() - ready.at < RECHECK_MS) return ready.args;
  let key: string;
  try {
    key = fingerprint();
  } catch {
    return Promise.resolve(viaTsx);
  }
  if (ready?.key === key) {
    ready.at = Date.now();
    return ready.args;
  }
  const out = path.join(CACHE, `cli-${key}.cjs`);
  const args = (async () => {
    try {
      if (!statSync(out, { throwIfNoEntry: false })) await compile(out);
      return [out];
    } catch (e) {
      process.stderr.write(`Linky: las herramientas arrancan sin compilar (más lento): ${errorLine(e, 200)}\n`);
      return viaTsx;
    }
  })();
  ready = { key, at: Date.now(), args };
  return args;
}

/** Caché del propio Node para no volver a analizar el archivo compilado en cada arranque. */
export const COMPILE_CACHE = path.join(CACHE, "node");
