/**
 * APLICAR una propuesta aprobada: 242 → 3. Entregado (tag y mención a Yolanda, adjuntos, Discusión, horas);
 * 453 → 4. Cerrado (adjuntos, Discusión, horas); Ripor → un reporte por Task del 453.
 * Idempotente: guarda el avance en ~/.linky/auto/<dia>-aplicado.json y retoma desde ahí.
 * Uso: npx tsx auto/aplicar.ts --fecha YYYY-MM-DD [--prueba]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { createHttpAzureClient } from "#lib/azure/client.js";
import { resolveAzureAccess } from "#lib/cli/azureCmd.js";
import { azureAuthHeaders } from "#lib/azure/client.js";
import { AUTO_DIR, PROYECTOS, guardarJson, hoyYmd, log } from "./comun.js";

const args = process.argv.slice(2);
const dia = args.includes("--fecha") ? args[args.indexOf("--fecha") + 1] : hoyYmd();
const PRUEBA = args.includes("--prueba");
const E = "aplicar";
const prop = JSON.parse(readFileSync(join(AUTO_DIR, `${dia}-propuesta.json`), "utf8"));
if (!prop.aprobada && !PRUEBA) throw new Error("La propuesta no está aprobada.");
if ((prop.errores ?? []).length) throw new Error(`La propuesta tiene errores: ${prop.errores.join("; ")}`);

const ST = join(AUTO_DIR, `${dia}-aplicado.json`);
const st: any = existsSync(ST) ? JSON.parse(readFileSync(ST, "utf8")) : {};
const save = () => { if (!PRUEBA) writeFileSync(ST, JSON.stringify(st, null, 1)); };
const [P242, P453] = PROYECTOS;
const access = await resolveAzureAccess({});
const base = access.organizationUrl;
const c242 = createHttpAzureClient({ organizationUrl: base, project: P242.name, ...access.auth });
const c453 = createHttpAzureClient({ organizationUrl: base, project: P453.name, ...access.auth });
const h = { ...azureAuthHeaders(access.auth), accept: "application/json", "content-type": "application/json" };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const YOLANDA = `<a href="#" data-vss-mention="version:2.0,D66C3995-9784-6DC3-A113-51F189864B2C">@Yolanda Jose Gomez Fagundez</a>`;
const url = (p: string, id: number) => `${base}/${encodeURIComponent(p)}/_workitems/edit/${id}`;
const comentar = async (p: string, id: number, html: string) => {
  const r = await fetch(`${base}/${encodeURIComponent(p)}/_apis/wit/workItems/${id}/comments?api-version=7.1-preview.4`, { method: "POST", headers: h, body: JSON.stringify({ text: html }) });
  if (!r.ok) throw new Error(`comentario ${id} HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
};
const conTag = (tags: string | undefined, tag: string) => (new RegExp(tag, "i").test(tags ?? "") ? tags! : [tags, tag].filter(Boolean).join("; "));
const D = `${dia}T05:00:00Z`;

for (const t of prop.tareas) {
  const s = (st[t.id242] ??= {});
  if (PRUEBA) { log(dia, E, `[prueba] ${t.id242}/${t.id453} ${t.horas} h "${t.titulo}" evid: ${(t.evidencias ?? []).map((e: string) => basename(e)).join(", ")}`); continue; }
  // Adjuntos (una sola subida; sirven para los dos proyectos).
  s.att ??= {};
  for (const e of t.evidencias ?? []) if (!s.att[e]) {
    const a = await c453.uploadAttachment(basename(e), "application/octet-stream", new Uint8Array(readFileSync(e)));
    s.att[e] = a.url; save(); log(dia, E, `adjunto ${basename(e)}`);
  }
  const links = Object.entries(s.att).map(([e, u]) => `<a href="${u}?fileName=${encodeURIComponent(basename(e))}">${esc(basename(e))}</a>`).join("<br>");
  const rels = Object.values(s.att).map((u) => ({ op: "add", path: "/relations/-", value: { rel: "AttachedFile", url: u } }));
  const campos = (w: any, tag: string) => [
    ...(t.cambia_titulo ? [{ op: "add", path: "/fields/System.Title", value: t.titulo }] : []),
    { op: "add", path: "/fields/System.Description", value: `<div>${esc(t.descripcion)}</div>` },
    { op: "add", path: "/fields/System.Tags", value: conTag(w.fields["System.Tags"], tag) },
  ];
  // 242: campos + adjuntos, Discusión con mención, horas y Entregado (nunca Cerrado).
  if (!s.d242) { const w = await c242.getWorkItem(t.id242); await c242.updateWorkItem(t.id242, [...campos(w, "YOLANDA GOMEZ"), ...rels], { ifMatchRev: w.rev }); s.d242 = true; save(); }
  if (!s.c242) { await comentar(P242.name, t.id242, `<div>${YOLANDA} ${esc(t.realizado)}</div><div>Evidencia:<br>${links || "(sin adjuntos)"}<br><a href="${url(P453.name, t.id453)}">Task ${t.id453} (453)</a></div>`); s.c242 = true; save(); }
  if (!s.e242) { await c242.updateWorkItem(t.id242, [
    { op: "add", path: "/fields/Microsoft.VSTS.Scheduling.CompletedWork", value: t.horas },
    { op: "add", path: "/fields/Microsoft.VSTS.Scheduling.RemainingWork", value: 0 },
    { op: "add", path: "/fields/Custom.FechadeEntregaReal", value: D },
    { op: "add", path: "/fields/System.State", value: P242.final },
  ]); s.e242 = true; save(); log(dia, E, `242 ${t.id242} → ${P242.final}`); }
  // 453: campos + adjuntos, Discusión, horas y Cerrado.
  if (!s.d453) { const w = await c453.getWorkItem(t.id453); await c453.updateWorkItem(t.id453, [...campos(w, "YOLANDA GOMEZ"), ...rels], { ifMatchRev: w.rev }); s.d453 = true; save(); }
  if (!s.c453) { await comentar(P453.name, t.id453, `<div>${esc(t.realizado)}</div><div>Evidencia:<br>${links || "(sin adjuntos)"}</div>`); s.c453 = true; save(); }
  if (!s.e453) { await c453.updateWorkItem(t.id453, [
    { op: "add", path: "/fields/Microsoft.VSTS.Scheduling.CompletedWork", value: t.horas },
    { op: "add", path: "/fields/Microsoft.VSTS.Scheduling.RemainingWork", value: 0 },
    { op: "add", path: "/fields/System.State", value: P453.final },
  ]); s.e453 = true; save(); log(dia, E, `453 ${t.id453} → ${P453.final}`); }
}

// Ripor: un reporte por Task del 453, en secuencia (cada preview caduca al crear otro).
const RAIZ = join(import.meta.dirname, "..");
const LINKY = (a: string[]) => execFileSync(process.execPath, [join(RAIZ, "node_modules", "tsx", "dist", "cli.mjs"), join(RAIZ, "agent", "lib", "cli", "main.ts"), ...a], { cwd: RAIZ, encoding: "utf8", timeout: 5 * 60_000 });
const yaRipor = JSON.parse(LINKY(["ripor", "list", "--date", dia]));
const evid = (id: number) => `https://dev.azure.com/Linktic/453%20-%20PROYECTO%20MONITOREO%20DE%20EQUIPOS%20CPE_2026/_workitems/edit/${id}`;
for (const t of prop.tareas) {
  const s = st[t.id242] ??= {};
  if (s.ripor || (yaRipor.reports ?? []).some((r: any) => String(r.evidence ?? "").endsWith(`/${t.id453}`))) { log(dia, E, `Ripor ${t.id453} ya estaba`); s.ripor ??= "existente"; save(); continue; }
  const draftF = join(AUTO_DIR, `${dia}-ripor-draft-${t.id453}.json`), prevF = join(AUTO_DIR, `${dia}-ripor-${t.id453}.json`);
  writeFileSync(draftF, JSON.stringify({ op: "create", dateYmd: dia, draft: { dateYmd: dia, areaProjectLabel: "453 - PROYECTO MONITOREO DE EQUIPOS CPE 2026", taskLabel: "Tarea Personalizada", hours: t.horas, description: t.realizado, evidenceUrls: [evid(t.id453)], transportLabel: prop.transporte, transportIsDailyOverride: true,
    explicitUnderHoursRequest: { dateYmd: dia, hours: t.horas, reason: `El día se reporta en ${prop.tareas.length} registro(s), uno por Task de Azure del 453, que suman 8,5 h` } }, coverageProof: { sustainedActivityHours: t.horas, coversDraftDedication: true, source: "azure_confirmed" } }, null, 1));
  if (PRUEBA) { log(dia, E, `[prueba] Ripor ${t.id453} ${t.horas} h`); continue; }
  const pv = JSON.parse(LINKY(["ripor", "preview", "--date", dia, "--draft", draftF, "--out", prevF]));
  if ((pv.blockers ?? []).length) throw new Error(`Ripor ${t.id453} bloqueado: ${JSON.stringify(pv.blockers)}`);
  const ap = JSON.parse(LINKY(["ripor", "apply", "--preview", prevF, "--approve", "--by", "rafael.escalante", "--snapshot", pv.snapshotHash]));
  if (!ap.result?.ok) throw new Error(`Ripor ${t.id453} falló: ${JSON.stringify(ap.result?.errors ?? ap)}`);
  s.ripor = true; save(); log(dia, E, `Ripor ${t.id453} ${t.horas} h creado`);
}
const ripor = JSON.parse(LINKY(["ripor", "list", "--date", dia]));
const resumen = { dia, tareas: prop.tareas.map((t: any) => ({ id242: t.id242, id453: t.id453, horas: t.horas, titulo: t.titulo })), riporTotal: ripor.totalHours, riporReportes: (ripor.reports ?? []).map((r: any) => r.id) };
guardarJson(`${dia}-resultado.json`, resumen);
log(dia, E, `listo: Ripor ${ripor.totalHours} h`);
console.log(JSON.stringify(resumen));
