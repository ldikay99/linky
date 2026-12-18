/**
 * La tabla de formatos del manual sale de aquí: un archivo por formato recorre lo que Linky hace de verdad (recibirlo, mostrarlo,
 * dárselo a la IA, cambiarlo y generarlo) y el resultado se compara con lo que dice el manual. Si algo cambia en el código, la
 * prueba falla hasta que el manual diga lo mismo. `LINKY_FORMATOS=escribir` lo escribe en el manual.
 * Sin modelos de verdad: uno simulado que no lee nada directo y un transcriptor falso.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { buildDocument, DOCUMENT_TOOLS } from "../server/documents/index.js";
import { describeAttachment } from "../server/files/describe.js";
import { createFiles } from "../server/files/files.js";
import { runTool, type ToolContext } from "../server/linky/tools.js";
import { createMemory } from "../server/memory/memory.js";
import * as fx from "./archivos-fixtures.js";
import { phone } from "./video-fixtures.js";
import { USO_TOPES } from "../shared/limits.js";
import { clockOf } from "../shared/video.js";
import { closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const MANUAL = new URL("../../docs/MANUAL-DE-USO.md", import.meta.url);
const START = "<!-- formatos: la escribe web/tests/formatos-matriz.test.ts -->";
const END = "<!-- /formatos -->";
const W = "Marcador";
const who = { author: "Jonathan Contreras", today: "2026-12-16" };

/** Formato, archivo de ejemplo y una palabra que dice por dentro (null: no tiene texto). */
type Row = { label: string; name: string; bytes: () => Promise<Buffer> | Buffer; word: string | null; change?: Record<string, unknown> };
const doc = async (formato: string) => (await buildDocument({ formato, titulo: "Informe", secciones: [{ titulo: "Resumen", bloques: [{ tipo: "parrafo", texto: `${W} de prueba.` }] }] }, who)).bytes;
const book = async (formato: string) => (await buildDocument({ formato, titulo: "Datos", hojas: [{ nombre: "Datos", columnas: [{ titulo: "Nombre" }, { titulo: "Valor", formato: "entero" }], filas: [[W, 1], ["Otro", 2]] }] }, who)).bytes;
const deck = async (formato: string) => (await buildDocument({ formato, titulo: "Plan", diapositivas: [{ diseno: "portada", titulo: "Plan" }, { titulo: W, puntos: ["Uno"] }] }, who)).bytes;
const ROWS: Row[] = [
  { label: "Word (.docx)", name: "a.docx", bytes: () => fx.docx([`${W} de prueba.`]), word: W },
  { label: "Word 97-2003 (.doc)", name: "a.doc", bytes: () => fx.doc(`${W} `, "de prueba."), word: W },
  { label: "Excel (.xlsx)", name: "a.xlsx", bytes: () => fx.xlsx([["Nombre", "Valor"], [W, "1"]]), word: W, change: { accion: "celdas", en: "h1", valores: { B2: 5 } } },
  { label: "Excel 97-2003 (.xls)", name: "a.xls", bytes: () => fx.fixture("tabla.xls"), word: "Planeación", change: { accion: "celdas", en: "h1", valores: { B2: 5 } } },
  { label: "PowerPoint (.pptx)", name: "a.pptx", bytes: () => deck("pptx"), word: W },
  { label: "PowerPoint 97-2003 (.ppt)", name: "a.ppt", bytes: () => fx.ppt(W, "Uno"), word: W },
  { label: "Texto OpenDocument (.odt)", name: "a.odt", bytes: () => doc("odt"), word: W },
  { label: "Hoja OpenDocument (.ods)", name: "a.ods", bytes: () => book("ods"), word: W, change: { accion: "celdas", en: "h1", valores: { B2: 5 } } },
  { label: "Presentación OpenDocument (.odp)", name: "a.odp", bytes: () => deck("odp"), word: W },
  { label: "PDF", name: "a.pdf", bytes: () => doc("pdf"), word: W },
  { label: "RTF", name: "a.rtf", bytes: () => doc("rtf"), word: W },
  { label: "Pages, Numbers y Keynote", name: "a.pages", bytes: () => fx.iwork({ name: "QuickLook/Preview.jpg", bytes: fx.fixture("vista.jpg") }), word: null },
  { label: "Página web (.html)", name: "a.html", bytes: () => Buffer.from(`<!doctype html><title>Informe</title><p>${W} de prueba.</p>`), word: W },
  { label: "Markdown", name: "a.md", bytes: () => Buffer.from(`# Informe\n\n${W} de prueba.\n`), word: W },
  { label: "Texto (.txt)", name: "a.txt", bytes: () => Buffer.from(`${W} de prueba.\n`), word: W },
  { label: "CSV", name: "a.csv", bytes: () => Buffer.from(`Nombre,Valor\n${W},1\n`), word: W, change: { accion: "celdas", en: "h1", valores: { B2: 5 } } },
  { label: "TSV", name: "a.tsv", bytes: () => Buffer.from(`Nombre\tValor\n${W}\t1\n`), word: W, change: { accion: "celdas", en: "h1", valores: { B2: 5 } } },
  { label: "JSON", name: "a.json", bytes: () => Buffer.from(`{"nombre": "${W}"}\n`), word: W },
  { label: "JSON por líneas (.jsonl)", name: "a.jsonl", bytes: () => Buffer.from(`{"nombre": "${W}"}\n{"nombre": "Otro"}\n`), word: W },
  { label: "XML", name: "a.xml", bytes: () => Buffer.from(`<?xml version="1.0"?><datos><nombre>${W}</nombre></datos>\n`), word: W },
  { label: "Código y configuración (py, js, ts, sql, yaml, css, log…)", name: "a.py", bytes: () => Buffer.from(`# ${W}\nprint("hola")\n`), word: W },
  { label: "SVG", name: "a.svg", bytes: () => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>${W}</text></svg>`), word: W },
  { label: "PNG", name: "a.png", bytes: () => fx.fixture("foto.png"), word: null },
  { label: "JPG", name: "a.jpg", bytes: () => fx.fixture("foto.jpg"), word: null },
  { label: "WebP", name: "a.webp", bytes: () => fx.fixture("foto.webp"), word: null },
  { label: "HEIC, AVIF, TIFF, BMP e ICO", name: "a.heic", bytes: () => fx.fixture("foto.heic"), word: null },
  { label: "Correo (.eml)", name: "a.eml", bytes: () => Buffer.from(fx.eml), word: "revisión" },
  { label: "Correo de Outlook (.msg)", name: "a.msg", bytes: () => fx.msg("Asunto", `${W} de prueba.`, "ana@ejemplo.test"), word: W },
  { label: "Audio (mp3, wav, m4a, ogg…)", name: "a.wav", bytes: () => fx.wav(), word: "transcrito" },
  { label: "Comprimidos (zip, rar, 7z, tar, gz…)", name: "a.zip", bytes: () => fx.zip({ "a.txt": new Uint8Array(4) }), word: null },
  // La de video va al final: su ampliación la lleva otra parte del trabajo.
  { label: "Video (mp4, webm, mov…)", name: "a.mp4", bytes: () => phone(), word: null },
];

const ai: Ai = { status: { configured: true, provider: "deepseek", model: "m" }, model: null, transcriber: null, embedder: null, problem: null, readsNatively: () => false, dictation: "server", transcribe: async () => "Esto fue transcrito." } as Ai;
/** Qué formatos sale de cada herramienta de crear. */
const made = new Set(DOCUMENT_TOOLS.filter((t) => t.name !== "documento_cambiar").flatMap((t) => ((t.schema as { properties?: { formato?: { enum?: string[] } } }).properties?.formato?.enum ?? [])));

it("la tabla de formatos del manual dice lo que Linky hace", async () => {
  const t = await openTestStore("sqlite");
  const files = createFiles(t.dir, t.keys, t.store);
  const user = await t.store.createUser("Jonathan Contreras", null, "usuario");
  const conv = await t.store.createConversation(user.id, "Chat");
  const ctx: ToolContext = { user, conversationId: conv, ws: {} as never, files, memory: createMemory(t.store, null), history: { messages: [], previews: {} } as never, deliver: () => undefined };
  const tool = async (name: string, input: Record<string, unknown>) => {
    const r = await runTool(name, input, ctx);
    return { ok: r.ok, text: r.text, json: r.ok ? (JSON.parse(r.text) as Record<string, unknown>) : {} };
  };
  const lines: string[] = [];
  for (const row of ROWS) {
    const ext = row.name.split(".")[1];
    let saved: Awaited<ReturnType<typeof files.save>> | null = null;
    try {
      saved = await files.save(user.id, row.name, Buffer.from(await row.bytes()));
      await t.store.linkFiles(user.id, conv, [saved.id]);
    } catch {
      /* no se recibe */
    }
    const real = saved?.name.split(".").pop();
    let receive = !saved ? "No" : real !== ext ? `Sí, como ${real!.toUpperCase()}` : "Sí";
    if (saved?.kind === "video") {
      // El tope: con uno más corto que el video, el servidor lo rechaza y pide recortarlo.
      const short = createFiles(t.dir, t.keys, t.store, { videoSeconds: 0.1 });
      const no = await short.save(user.id, row.name, Buffer.from(await row.bytes())).then(() => "", (e: Error) => e.message);
      if (/Recorta/.test(no) && /solo evidencia/.test(saved.note ?? "")) receive = `Como evidencia, de hasta ${clockOf(USO_TOPES.video.def)} (lo cambia el admin); uno más largo se recorta antes de subirlo`;
    }
    let see = "—";
    let read = "—";
    let change = "—";
    if (saved) {
      // Se ve: lo que el visor recibe del servidor.
      if (saved.kind === "image") see = "Sí";
      else if (saved.kind === "pdf") see = "Como en su programa";
      else if (saved.kind === "audio" || saved.kind === "video") see = "Con el reproductor del navegador";
      else if (/^html?$/.test(ext)) see = (await files.page(user.id, saved.id)) ? "Aislada, sin sus guiones" : "No";
      else {
        const v = await files.view(user.id, saved.id, "0").catch(() => null);
        const p = v && (JSON.parse((v.gzip ? gunzipSync(v.bytes) : Buffer.from(v.bytes)).toString()) as { kind: string; notes?: string[]; sheets?: Array<{ plain?: boolean }> });
        const notes = (p?.notes ?? []).join(" ");
        see = !p ? "No" : p.kind === "none" ? (/vista previa/.test(notes + JSON.stringify(p)) ? "Su vista previa" : "No") : /solo con su texto/.test(notes) ? "Solo su texto" : p.kind === "grid" && p.sheets?.[0]?.plain ? "Sus datos, sin formato" : p.kind === "text" ? "Como texto" : "Como en su programa";
      }
      // Lo lee la IA: lo que de verdad le llega.
      const said = (await describeAttachment({ files, ai }, user.id, { id: saved.id, name: saved.name, mediaType: saved.mediaType })).map((x) => ("text" in x ? x.text : "[archivo]")).join("\n");
      const seeing = (await describeAttachment({ files, ai: { ...ai, readsNatively: () => true } }, user.id, { id: saved.id, name: saved.name, mediaType: saved.mediaType })).some((x) => x.type === "file");
      read = /no los mira, no los escucha/.test(said) ? "No: sabe cuánto dura y pesa, no qué muestra" : row.word && said.includes(row.word) ? (row.word === "transcrito" ? "Si el servidor transcribe" : "Sí") : /vista previa/.test(said) ? "Su vista previa, si su modelo lee imágenes" : seeing ? (saved.kind === "image" ? "Si su modelo lee imágenes; si no, el texto que traiga (OCR)" : "Si su modelo lee imágenes") : "No";
      // Se cambia: un cambio de verdad con documento_cambiar.
      const word = row.word && row.word !== "transcrito" ? row.word : null;
      const asked = row.change ?? (word ? { accion: "reemplazar", buscar: word, reemplazo: "Cambiado" } : null);
      const r = asked ? await tool("documento_cambiar", { id: saved.id, cambios: [asked] }) : saved.kind === "image" ? await tool("documento_cambiar", { id: saved.id, formato: real === "png" ? "jpg" : "png" }) : null;
      const avisos = String((r?.json.avisos as string[] | undefined)?.join(" ") ?? "");
      if (r?.ok && saved.kind === "image" && !asked) change = "Pasa a PNG, JPG o WebP";
      else if (r?.ok) change = r.json.formato !== real ? `Se rehace en ${String(r.json.formato).toUpperCase()}` : /rehízo/.test(avisos) ? "Sí, rehecho sin su diseño" : "Sí, en su sitio";
      else if (saved.kind === "pdf" && (await tool("pdf_cambiar", { id: saved.id, pasos: [{ accion: "girar", grados: 90 }] })).ok) change = "Sus páginas, no su texto";
      else if (saved.kind === "email" && (await tool("correo_crear", { id: saved.id, asunto: "Otro" })).ok) change = "Como borrador nuevo";
      else change = "No";
    }
    // Se genera: alguna herramienta lo arma.
    const plain = (await tool("archivo_crear", { nombre: `b.${ext}`, contenido: ext === "json" || ext === "jsonl" ? "{}" : "x" })).ok;
    const make = made.has(ext) ? "Sí" : ext === "eml" && (await tool("correo_crear", { asunto: "Hola", texto: "x" })).ok ? "Como borrador" : plain ? "Sí, como texto" : "No";
    lines.push(`| ${row.label} | ${receive} | ${see} | ${read} | ${change} | ${make} |`);
  }
  const table = ["| Formato | Se recibe | Se ve | Lo lee la IA | Se cambia | Se genera |", "|---|---|---|---|---|---|", ...lines].join("\n");
  const manual = readFileSync(MANUAL, "utf8").replace(/\r\n/g, "\n");
  const [a, b] = [manual.indexOf(START), manual.indexOf(END)];
  expect(a, "el manual tiene la tabla entre sus marcas").toBeGreaterThan(0);
  if (process.env.LINKY_FORMATOS === "escribir") writeFileSync(MANUAL, `${manual.slice(0, a + START.length)}\n${table}\n${manual.slice(b)}`);
  else expect(manual.slice(a + START.length, b).trim()).toBe(table);
}, 240_000);
