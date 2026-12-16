/** Deja compilado el CLI para el MCP y la web (ver cliEntry.ts). Lo corre la imagen de Docker al construirse. */
import { cliEntry } from "./cliEntry.js";

const entry = await cliEntry();
if (!entry[0].endsWith(".cjs") || entry.length !== 1) throw new Error("No se pudo compilar el CLI.");
process.stdout.write(`CLI compilado: ${entry[0]}\n`);
