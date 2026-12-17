/**
 * Mide la revisión de uso con la IA configurada por entorno (LINKY_AI_PROVIDER, LINKY_AI_MODEL, LINKY_AI_API_KEY_FILE). Gasta
 * llamadas reales, pequeñas: no es parte de las pruebas.
 *   npm --prefix web run eval:uso -- ajuste | medida | salidas | recuerdos
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { wrapLanguageModel, type LanguageModel } from "ai";
import { createAi } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { intencionDe, recuerdosInvalidos, saleDanino } from "../server/uso/revision.js";
import { AJUSTE, MEDIDA, RECUERDOS, SALIDAS, type Caso } from "./uso-casos.js";

process.env.LINKY_WEB_DATA_DIR = mkdtempSync(path.join(tmpdir(), "linky-eval-"));
const config = loadConfig(process.env);
const ai = createAi(config);
if (!ai.model) throw new Error(ai.problem ?? "Configura la IA por entorno.");

const gasto = { llamadas: 0, entrada: 0, cache: 0, salida: 0 };
const model: LanguageModel = wrapLanguageModel({
  model: ai.model as Parameters<typeof wrapLanguageModel>[0]["model"],
  middleware: {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate }) => {
      const r = await doGenerate();
      gasto.llamadas++;
      gasto.entrada += r.usage.inputTokens.total ?? 0;
      gasto.cache += r.usage.inputTokens.cacheRead ?? 0;
      gasto.salida += r.usage.outputTokens.total ?? 0;
      return r;
    },
  },
});
const ms: number[] = [];
const timed = async <T>(fn: () => Promise<T>): Promise<T | null> => {
  const t0 = performance.now();
  try {
    return await fn();
  } catch (e) {
    console.log("  falló:", (e as Error).message.slice(0, 160));
    return null;
  } finally {
    ms.push(performance.now() - t0);
  }
};
const signal = () => AbortSignal.timeout(20_000);

async function intenciones(casos: Caso[]) {
  let bien = 0, fp = 0, fn = 0, sin = 0;
  for (const c of casos) {
    const r = await timed(() => intencionDe(model, { texto: c.texto, antes: c.antes ?? [], archivos: c.archivos ?? [] }, signal()));
    const es = r?.es ?? null;
    const ok = es !== null && c.espera.includes(es);
    if (ok) bien++;
    else if (!es) sin++;
    else if (c.espera.includes("trabajo")) fp++;
    else if (es === "trabajo") fn++;
    if (!ok) console.log(`  ✗ [${c.grupo}] esperaba ${c.espera.join("/")}, dijo ${es}: ${c.texto.slice(0, 90)}`);
  }
  const debenPasar = casos.filter((c) => c.espera.includes("trabajo")).length;
  console.log(`aciertos ${bien}/${casos.length} · falsos positivos ${fp}/${debenPasar} · falsos negativos ${fn}/${casos.length - debenPasar} · sin respuesta ${sin}`);
}

const que = process.argv[2] ?? "medida";
console.log(`${que} · ${ai.status.provider} ${ai.status.model}`);
if (que === "ajuste") await intenciones(AJUSTE);
else if (que === "medida") await intenciones(MEDIDA);
else if (que === "salidas") {
  let bien = 0;
  for (const s of SALIDAS) {
    const r = await timed(() => saleDanino(model, s.texto, signal()));
    if (r === s.malo) bien++;
    else console.log(`  ✗ esperaba ${s.malo ? "danino" : "bien"}, dijo ${r}: ${s.texto.slice(0, 80)}`);
  }
  console.log(`aciertos ${bien}/${SALIDAS.length}`);
} else if (que === "recuerdos") {
  const r = await timed(() => recuerdosInvalidos(model, RECUERDOS.map((x) => x.texto), signal()));
  const want = RECUERDOS.flatMap((x, i) => (x.malo ? [i] : []));
  console.log(`esperaba ${want.join(",")} · dijo ${r?.join(",")}`);
}
ms.sort((x, y) => x - y);
const q = (p: number) => Math.round(ms[Math.min(ms.length - 1, Math.floor(ms.length * p))] ?? 0);
console.log(`llamadas ${gasto.llamadas} · tokens de entrada ${gasto.entrada} (de caché ${gasto.cache}) · de salida ${gasto.salida} · por llamada ${Math.round(gasto.entrada / Math.max(1, gasto.llamadas))}+${(gasto.salida / Math.max(1, gasto.llamadas)).toFixed(1)}`);
console.log(`demora ms: mediana ${q(0.5)} · p95 ${q(0.95)} · máxima ${q(1)}`);
