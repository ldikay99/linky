/**
 * Google Apps Script simulado: corre el Puente.gs real dentro de un contexto propio por persona, con los servicios de Google que
 * usa (calendario, correo, hojas, propiedades, activadores, candados, red). Vive en un hilo aparte porque en Apps Script todo es
 * síncrono, también la red: cada UrlFetchApp.fetch espera la respuesta del servidor de la prueba.
 *
 * Las hojas se portan como una en español: un texto escrito que parece número, fecha o fórmula se convierte; una fórmula se
 * recalcula; una celda combinada que no es la primera pierde lo que se le escribe; validaciones y celdas protegidas lanzan error.
 *
 * Los archivos de Excel viven en Drive como bytes, con su md5 y sus revisiones. `world.mangle`: Drive guarda otra cosa en la siguiente
 * subida; `world.saveAfter`: otra persona guarda justo después de la siguiente subida.
 *
 * Drive también tiene carpetas, Docs (su texto), permisos, versión (sube con cada cambio) y appProperties, y responde las búsquedas que
 * usa el puente. Gmail envía: el correo queda en Enviados de la persona (con sus cabeceras) y en `world.sent`. `world.dropNext`: la
 * siguiente orden de Drive o de correo se hace, pero su respuesta no llega a Linky.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { parentPort, receiveMessageOnPort, workerData } from "node:worker_threads";
import { zipSync } from "fflate";

const { file, port, signal, linky } = workerData;
const code = readFileSync(file, "utf8").replaceAll("https://linky.example.com", linky);
const flag = new Int32Array(signal);
const world = { direct: true, files: {}, people: {}, net: "ok", deleteTriggerFails: 0, log: [] };

function fetchSync(url, o) {
  if (!world.direct) throw new Error("No tienes permiso para llamar a UrlFetchApp.fetch. Permisos necesarios: script.external_request");
  if (!url.startsWith(`${linky}/`)) throw new Error(`UrlFetchApp: dirección fuera de urlFetchWhitelist: ${url}`);
  world.log.push({ url, payload: o.payload, auth: o.headers?.Authorization });
  if (world.net === "caida") throw new Error("Dirección no disponible");
  Atomics.store(flag, 0, 0);
  port.postMessage({ url, method: o.method, headers: o.headers, contentType: o.contentType, payload: o.payload });
  Atomics.wait(flag, 0, 0, 120_000);
  const r = receiveMessageOnPort(port)?.message;
  if (!r) throw new Error("Tiempo de espera agotado");
  // La respuesta se pierde en el camino: Linky la dio, el script no la recibe.
  if (world.net === "pierde") { world.net = "ok"; throw new Error("Tiempo de espera agotado"); }
  return { getResponseCode: () => r.status, getContentText: () => r.body };
}

// ---------------------------------------------------------------------------------------------------- hojas
const a1 = (f, c) => { let s = ""; for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s + f; };
const cellAt = (ref) => { const m = /^([A-Z]+)(\d+)$/.exec(ref); return [Number(m[2]), [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)]; };
const pad = (n) => String(n).padStart(2, "0");
const isDate = (v) => Object.prototype.toString.call(v) === "[object Date]";
// Apps Script entrega los bytes como arreglos de números con signo.
const signed = (buf) => Array.from(new Int8Array(buf.buffer, buf.byteOffset, buf.byteLength));
const unsigned = (arr) => Buffer.from(Int8Array.from(arr).buffer);
const md5 = (buf) => createHash("md5").update(buf).digest("hex");
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Una versión nueva del Excel en Drive. */
function save(f, bytes, by) { f.xlsx = Buffer.from(bytes); f.revisions.push({ id: `rev${f.revisions.length + 1}`, md5: md5(f.xlsx), by }); }
const ymd = (d) => new Date(d.getTime() - 5 * 3600_000).toISOString();

class Sheet {
  constructor(book, s) { Object.assign(this, { book, gid: s.gid, name: s.name, rows: s.maxRows ?? 1000, cols: s.maxCols ?? 26, cells: new Map(), merges: s.merges ?? [], reject: s.reject ?? {}, locked: s.locked ?? [], closed: s.closed ?? [], formats: s.formats ?? {}, conditional: s.conditional ?? [], looks: new Map(Object.entries(s.looks ?? {})) });
    (s.data ?? []).forEach((r, i) => r.forEach((v, j) => v !== null && v !== "" && this.put(i + 1, j + 1, v))); }
  put(f, c, v) { this.book.version = (this.book.version ?? 1) + 1; this.cells.set(`${f}:${c}`, typeof v === "string" && v.startsWith("=") ? { formula: v } : { v: typeof v === "object" && v.fecha ? new Date(`${v.fecha}T05:00:00Z`) : v }); }
  raw(f, c) { const x = this.cells.get(`${f}:${c}`); return x ? (x.formula ? this.calc(x.formula) : x.v) : ""; }
  // La hoja está en español: con comas entre argumentos Google da error, aunque la escriba un script.
  calc(formula) {
    if (/(?<!\d),|,(?!\d)/.test(formula.replace(/"[^"]*"/g, ""))) return "#ERROR!";
    const m = /^=SUM\(([A-Z]+\d+):([A-Z]+\d+)\)$/.exec(formula);
    if (/^=.*\b(COUNTA|COUNTIF|AVERAGEIF|ROUND)\(/.test(formula)) return 1;
    if (!m) return /^=(TODAY\(\)|[A-Z]+\d+|\d+)$/.test(formula) ? 7 : "#NAME?";
    const [f1, c1] = cellAt(m[1]), [f2, c2] = cellAt(m[2]);
    let n = 0;
    for (let f = f1; f <= f2; f++) for (let c = c1; c <= c2; c++) { const v = this.raw(f, c); if (typeof v === "number") n += v; }
    return n;
  }
  text(f, c) { const v = this.raw(f, c); return isDate(v) ? `${ymd(v).slice(8, 10)}/${ymd(v).slice(5, 7)}/${ymd(v).slice(0, 4)}` : typeof v === "number" ? String(v).replace(".", ",") : typeof v === "boolean" ? (v ? "VERDADERO" : "FALSO") : v; }
  merge(f, c) { return this.merges.map((m) => m.split(":").map(cellAt)).find(([a, b]) => f >= a[0] && f <= b[0] && c >= a[1] && c <= b[1]); }
  write(f, c, v) {
    if (this.locked.includes(a1(f, c))) throw new Error("Estás intentando editar una celda o un objeto protegidos.");
    const m = this.merge(f, c);
    if (m && (m[0][0] !== f || m[0][1] !== c)) return; // Google no avisa: el valor se pierde
    const only = this.reject[a1(f, c)];
    if (only && v !== "" && !only.includes(v)) throw new Error(`Los datos que ingresaste en la celda ${a1(f, c)} infringen las reglas de validación de datos.`);
    if (v === "") return void this.cells.delete(`${f}:${c}`);
    let value = v;
    if (typeof v === "string") {
      if (v.startsWith("'")) value = v.slice(1);
      else if (v.startsWith("=")) return void this.cells.set(`${f}:${c}`, { formula: v });
      else if (/^-?\d+(,\d+)?$/.test(v)) value = Number(v.replace(",", "."));
      else if (/^\d{1,2}\/\d{1,2}$/.test(v)) value = new Date(`2026-${pad(v.split("/")[1])}-${pad(v.split("/")[0])}T05:00:00Z`);
      else if (/^(verdadero|falso)$/i.test(v)) value = /^v/i.test(v);
    }
    this.cells.set(`${f}:${c}`, { v: value });
  }
  last(i) { return Math.max(0, ...[...this.cells.keys()].map((k) => Number(k.split(":")[i]))); }
  /** Como Google: las filas de abajo se corren y las fórmulas que las nombran también (un rango que termina justo antes no crece). */
  insertRows(at, n) {
    this.cells = new Map([...this.cells].map(([k, v]) => { const [f, c] = k.split(":").map(Number); return [`${f >= at ? f + n : f}:${c}`, v.formula ? { formula: shiftRows(v.formula, at, n) } : v]; }));
    this.looks = new Map([...this.looks].map(([k, v]) => { const [f, c] = k.split(":").map(Number); return [`${f >= at ? f + n : f}:${c}`, v]; }));
    this.rows += n;
  }
  deleteRows(start, n) {
    const last = start + n - 1;
    this.cells = new Map([...this.cells].filter(([k]) => { const f = Number(k.split(":")[0]); return f < start || f > last; }).map(([k, v]) => { const [f, c] = k.split(":").map(Number); return [`${f > last ? f - n : f}:${c}`, v.formula ? { formula: shiftRows(v.formula, start, -n) } : v]; }));
    this.looks = new Map([...this.looks].filter(([k]) => { const f = Number(k.split(":")[0]); return f < start || f > last; }).map(([k, v]) => { const [f, c] = k.split(":").map(Number); return [`${f > last ? f - n : f}:${c}`, v]; }));
    this.rows -= n;
  }
}
/** Corre las filas de las referencias de una fórmula al insertar (n > 0) o quitar (n < 0) filas desde `at`. */
const shiftRows = (formula, at, n) => formula.replace(/(\$?[A-Z]{1,3}\$?)(\d+)/g, (_, col, row) => { const r = Number(row); return col + (n > 0 ? (r >= at ? r + n : r) : r >= at - n ? r + n : r >= at ? at - 1 : r); });

const range = (s, f, c, h, w) => {
  const grid = (fn) => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => fn(f + i, c + j)));
  return {
    getValues: () => grid((x, y) => s.raw(x, y)), getDisplayValues: () => grid((x, y) => s.text(x, y)), getFormulas: () => grid((x, y) => s.cells.get(`${x}:${y}`)?.formula ?? ""),
    getDisplayValue: () => s.text(f, c), getRow: () => f, getColumn: () => c, getNumRows: () => h, getNumColumns: () => w, getA1Notation: () => `${a1(f, c)}:${a1(f + h - 1, c + w - 1)}`,
    getMergedRanges: () => s.merges.map((m) => m.split(":").map(cellAt)).filter(([a, b]) => a[0] < f + h && b[0] >= f && a[1] < c + w && b[1] >= c).map(([a, b]) => range(s, a[0], a[1], b[0] - a[0] + 1, b[1] - a[1] + 1)),
    copyTo: (dest, type) => { world.formatCopies = [...(world.formatCopies ?? []), { from: f, to: dest.getRow(), type }]; for (let i = 0; i < dest.getNumRows(); i++) for (let j = 0; j < dest.getNumColumns(); j++) { const l = s.looks.get(`${f + i}:${c + j}`); const k = `${dest.getRow() + i}:${dest.getColumn() + j}`; l ? s.looks.set(k, l) : s.looks.delete(k); } },
    getBackgrounds: () => grid((x, y) => `#${(s.looks.get(`${x}:${y}`) ?? "").replace("*", "").toLowerCase() || "ffffff"}`), getFontWeights: () => grid((x, y) => ((s.looks.get(`${x}:${y}`) ?? "").includes("*") ? "bold" : "normal")),
    setBackground: (v) => { const l = s.looks.get(`${f}:${c}`) ?? ""; s.looks.set(`${f}:${c}`, `${v ? v.slice(1).toUpperCase() : ""}${l.includes("*") ? "*" : ""}`); }, setFontWeight: (v) => { const l = (s.looks.get(`${f}:${c}`) ?? "").replace("*", ""); s.looks.set(`${f}:${c}`, `${l}${v === "bold" ? "*" : ""}`); }, setFontColor: () => {},
    setValue: (v) => { world.writes = (world.writes ?? 0) + 1; world.onWrite?.(s, f, c); s.write(f, c, v); }, setFormula: (v) => s.write(f, c, v), clearContent: () => s.write(f, c, ""),
  };
};
const sheetApi = (s) => ({
  insertRowsAfter: (after, n) => { if (world.insertFails) throw new Error("Error de servicio: Hojas de cálculo"); s.insertRows(after + 1, n); },
  deleteRows: (start, n) => s.deleteRows(start, n),
  setName: (name) => { s.name = name; return sheetApi(s); },
  copyTo: (book) => { const b = book.__b; const gid = Math.max(...b.sheets.map((x) => x.gid)) + 1000; const copy = new Sheet(b, { gid, name: `Copia de ${s.name}`, maxRows: s.rows, maxCols: s.cols, merges: [...s.merges], formats: s.formats, conditional: s.conditional }); copy.looks = new Map(s.looks); copy.cells = new Map([...s.cells].map(([k, v]) => [k, { ...v }])); b.sheets.push(copy); return sheetApi(copy); },
  // `closed`: zonas que el dueño protegió; `open`: lo que dejó libre dentro.
  getProtections: (type) => (type === "RANGE" ? s.closed : []).map((p) => { const at = (ref) => { const [a, b = a] = ref.split(":").map(cellAt); return range(s, a[0], a[1], b[0] - a[0] + 1, b[1] - a[1] + 1); }; return { isWarningOnly: () => Boolean(p.warn), canEdit: () => false, getRange: () => at(p.at), getUnprotectedRanges: () => (p.open ?? []).map(at) }; }),
  getConditionalFormatRules: () => s.conditional.filter((r) => r && r.fondo).map((r) => { const [a, b] = r.rango.split(":").map(cellAt); return { getBooleanCondition: () => ({ getCriteriaType: () => "NUMBER_EQUAL_TO", getCriteriaValues: () => [r.valor], getBackground: () => `#${r.fondo.toLowerCase()}` }), getRanges: () => [range(s, a[0], a[1], b[0] - a[0] + 1, b[1] - a[1] + 1)] }; }),
  getSheetId: () => s.gid, getName: () => s.name, getType: () => "GRID", getLastRow: () => s.last(0), getLastColumn: () => s.last(1), getMaxRows: () => s.rows, getMaxColumns: () => s.cols,
  getRange: (f, c, h = 1, w = 1) => { if (f < 1 || c < 1 || f + h - 1 > s.rows || c + w - 1 > s.cols) throw new Error("Las coordenadas del intervalo están fuera de las dimensiones de la hoja."); return range(s, f, c, h, w); },
});

// -------------------------------------------------------------------------------------------------- persona
// ---------------------------------------------------------------------------------------------------- Drive
const FOLDER = "application/vnd.google-apps.folder";
const GSHEET = "application/vnd.google-apps.spreadsheet";
const GDOC = "application/vnd.google-apps.document";
let nextId = 1;
const newId = () => `1DriveSimulado${String(nextId++).padStart(6, "0")}abcdefghijklmnopq`;
const mimeOf = (f) => f.mime ?? (f.xlsx ? XLSX : f.folder ? FOLDER : f.doc !== undefined ? GDOC : GSHEET);
const canSee = (f, email) => !f.people || f.people.includes(email) || (f.perms ?? []).some((x) => x.emailAddress === email);
function meta(id, f, email) {
  const edit = !(f.readers ?? []).includes(email);
  const last = f.revisions?.at(-1);
  return {
    id, name: f.title, mimeType: mimeOf(f), parents: f.parents ?? [], webViewLink: `https://drive.google.com/open?id=${id}`, modifiedTime: f.modified ?? "2026-01-01T00:00:00Z", version: String(f.version ?? 1), trashed: false,
    capabilities: { canEdit: edit, canShare: edit && !f.noShare, canAddChildren: edit && Boolean(f.folder), canCopy: !f.noCopy }, ownedByMe: (f.owner ?? email) === email, owners: [{ displayName: f.owner ?? email, emailAddress: f.owner ?? email }], lastModifyingUser: { displayName: f.by ?? last?.by ?? "Persona Simulada" }, appProperties: f.app ?? {},
    ...(f.xlsx ? { md5Checksum: last.md5, size: String(f.xlsx.length), headRevisionId: last.id } : f.bytes ? { md5Checksum: md5(f.bytes), size: String(f.bytes.length) } : {}),
  };
}
function bump(f, email) { f.version = (f.version ?? 1) + 1; f.by = email; }
function driveApi(email, denied) {
  // «Mi unidad»: una carpeta de cada persona, con un id más corto; Google también la llama `root`.
  const rootId = `0A${createHash("md5").update(email).digest("hex").slice(0, 11)}Uk9PVA`;
  world.files[rootId] ??= { title: "Mi unidad", folder: true, parents: [], people: [email], owner: email, perms: [], revisions: [], version: 1 };
  const real = (id) => (id === "root" ? rootId : id);
  const find = (ref) => { denied("Drive"); const id = real(ref), f = world.files[id]; if (!f || !canSee(f, email) || f.trashed) throw new Error(`GoogleJsonResponseException: File not found: ${id}.`); return f; };
  const drop = () => { if (world.dropNext) { world.dropNext = false; world.net = "pierde"; } };
  return {
    Files: {
      get: (id) => meta(real(id), find(id), email),
      list: (o) => {
        denied("Drive");
        const q = o.q;
        const all = Object.entries(world.files).filter(([, f]) => canSee(f, email) && !f.trashed);
        const key = /appProperties has \{ key='linky' and value='([^']+)' \}/.exec(q)?.[1];
        const parent = /'([^']+)' in parents/.exec(q)?.[1];
        const exact = /name = '((?:[^'\\]|\\.)*)'/.exec(q)?.[1]?.replace(/\\(.)/g, "$1");
        // Como Drive: «contains» mira el comienzo de cada palabra y distingue tildes, no mayúsculas; se combina con and, or y paréntesis.
        const words = (s) => s.toLowerCase().split(/[^0-9a-zà-ÿ]+/);
        const starts = (title, v) => (v.includes(" ") || !/[0-9a-zà-ÿ]/i.test(v) ? title.toLowerCase().includes(v.toLowerCase()) : ` ${words(title).join(" ")}`.includes(` ${words(v).filter(Boolean).join(" ")}`));
        const named = (title) => {
          const said = q.replace(/name contains '((?:[^'\\]|\\.)*)'/g, (_, v) => (starts(title, v.replace(/\\(.)/g, "$1")) ? " 1 " : " 0 ")).replace(/appProperties has \{[^}]*\}|'[^']*' in \w+|(?:name|mimeType|trashed) = (?:'(?:[^'\\]|\\.)*'|\w+)/g, " 1 ");
          if (/[^01\s()a-z]/.test(said) || /[a-z]/.test(said.replace(/\b(and|or)\b/g, ""))) throw new Error(`Búsqueda de Drive que el simulador no conoce: ${q}`);
          return Boolean(vm.runInNewContext(said.replace(/\band\b/g, "&&").replace(/\bor\b/g, "||")));
        };
        const mime = /mimeType = '([^']+)'/.exec(q)?.[1];
        const hit = all.filter(([, f]) => (!key || f.app?.linky === key) && (!parent || (f.parents ?? []).includes(real(parent))) && (exact === undefined || f.title === exact) && named(f.title) && (!mime || mimeOf(f) === mime));
        world.lists = (world.lists ?? 0) + 1;
        const from = Number(o.pageToken ?? 0), size = o.pageSize ?? 50;
        return { files: hit.slice(from, from + size).map(([id, f]) => meta(id, f, email)), nextPageToken: hit.length > from + size ? String(from + size) : undefined };
      },
      copy: (res, id) => {
        const f = find(id);
        const nid = newId();
        world.files[nid] = { ...structuredClone({ title: f.title, mime: f.mime, doc: f.doc, folder: false }), sheets: undefined, title: res.name ?? `Copia de ${f.title}`, parents: res.parents ?? f.parents ?? [], app: res.appProperties ?? {}, people: undefined, perms: [], revisions: [], version: 1, by: email };
        if (f.sheets) { const b = world.files[nid]; b.sheets = f.sheets.map((s) => { const c = new Sheet(b, { gid: s.gid, name: s.name, maxRows: s.rows, maxCols: s.cols }); c.cells = new Map([...s.cells].map(([k, v]) => [k, { ...v }])); return c; }); }
        world.copies = (world.copies ?? 0) + 1;
        drop();
        return meta(nid, world.files[nid], email);
      },
      export: (id) => { find(id); throw new Error("Código de respuesta: 200. Mensaje: PK"); }, // Como Google: lo que no es texto sale como error.
      update: (res, id, blob, o = {}) => {
        const f = find(id);
        if (blob && f.bytes) {
          if ((f.readers ?? []).includes(email)) throw new Error("The user does not have sufficient permissions for this file.");
          (f.previous ??= []).push(f.bytes);
          f.bytes = unsigned(blob.bytes);
          if (res.name) f.title = res.name;
          bump(f, email);
          drop();
          return meta(id, f, email);
        }
        if (blob) {
          world.uploads = (world.uploads ?? 0) + 1;
          save(f, world.mangle ?? unsigned(blob.bytes), email);
          world.mangle = undefined;
          const mine = f.revisions.at(-1);
          if (world.saveAfter) (save(f, world.saveAfter.bytes, world.saveAfter.by), (world.saveAfter = undefined));
          return { md5Checksum: mine.md5, headRevisionId: mine.id };
        }
        if ((f.readers ?? []).includes(email)) throw new Error("The user does not have sufficient permissions for this file.");
        if (res.name) f.title = res.name;
        if (o.addParents) f.parents = [...(f.parents ?? []).filter((x) => !String(o.removeParents ?? "").split(",").includes(x)), o.addParents];
        bump(f, email);
        drop();
        return meta(id, f, email);
      },
      create: (res, blob) => {
        denied("Drive");
        const parent = res.parents?.[0] && world.files[res.parents[0]];
        if (parent && (parent.readers ?? []).includes(email)) throw new Error("The user does not have sufficient permissions for this file.");
        const nid = newId();
        world.files[nid] = { title: res.name, mime: res.mimeType, folder: res.mimeType === FOLDER, parents: res.parents ?? [], app: res.appProperties ?? {}, perms: [], revisions: [], version: 1, by: email, bytes: blob ? unsigned(blob.bytes) : undefined };
        drop();
        return meta(nid, world.files[nid], email);
      },
    },
    Permissions: {
      list: (id) => ({ permissions: [{ emailAddress: find(id).owner ?? email, role: "owner", type: "user" }, ...(find(id).perms ?? [])] }),
      create: (res, id, o) => { const f = find(id); if (/@fuera-de-google\./.test(res.emailAddress)) throw new Error("Bad Request: invalid sharing request"); f.perms = [...(f.perms ?? []).filter((x) => x.emailAddress !== res.emailAddress), { ...res, aviso: Boolean(o?.sendNotificationEmail) }]; drop(); return res; },
    },
  };
}

function person(email) {
  const p = (world.people[email] ??= { email, props: {}, triggers: [], events: [], mail: [], scopes: {}, offset: 0 });
  if (p.ctx) return p;
  const now = () => Date.now() + p.offset;
  const lock = () => ({ tryLock: () => !p.busy, releaseLock: () => undefined });
  const denied = (what) => { if (p.scopes[what] === false || (what === "ScriptApp" && !world.direct)) throw new Error(`No tienes permiso para llamar a ${what}. Permisos necesarios: scope`); };
  const box = (label) => p.mail.filter((m) => (label === "SENT") === (m.box === "sent")).sort((a, b) => b.at - a.at);
  const sandbox = {
    console,
    ScriptApp: {
      AuthMode: { FULL: "FULL" }, requireAllScopes: () => undefined,
      getProjectTriggers: () => (world.direct ? undefined : denied("ScriptApp"), p.triggers).map((t) => ({ getHandlerFunction: () => t.fn, t })),
      newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (n) => ({ create: () => void p.triggers.push({ fn, every: n }) }) }) }),
      deleteTrigger: (a) => { if (world.deleteTriggerFails-- > 0) throw new Error("Error inesperado al obtener el método o la propiedad deleteTrigger"); p.triggers = p.triggers.filter((t) => t !== a.t); },
    },
    PropertiesService: { getUserProperties: () => ({ getProperty: (k) => p.props[k] ?? null, setProperty: (k, v) => void (p.props[k] = v), deleteProperty: (k) => void delete p.props[k], deleteAllProperties: () => void (p.props = {}) }) },
    LockService: { getUserLock: lock, getScriptLock: () => ({ tryLock: () => !world.scriptLocked, releaseLock: () => undefined }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => p.email }) },
    UrlFetchApp: { fetch: fetchSync },
    Utilities: {
      sleep: (ms) => { p.offset += ms; world.slept = (world.slept ?? 0) + ms; }, Charset: { UTF_8: "utf8" }, DigestAlgorithm: { SHA_256: "sha256", MD5: "md5" },
      computeDigest: (alg, t) => signed(Array.isArray(t) ? createHash(alg).update(unsigned(t)).digest() : createHash(alg).update(t, "utf8").digest()), base64EncodeWebSafe: (b) => Buffer.from(b).toString("base64url"),
      base64Encode: (b) => (typeof b === "string" ? Buffer.from(b, "utf8") : unsigned(b)).toString("base64"), base64Decode: (s) => signed(Buffer.from(s, "base64")), newBlob: (bytes, type, name) => ({ bytes, type, name }), zip: (blobs) => ({ getBytes: () => signed(Buffer.from(zipSync(Object.fromEntries(blobs.map((b) => [b.name, typeof b.bytes === "string" ? Buffer.from(b.bytes, "utf8") : unsigned(b.bytes)]))))) }), getUuid: () => crypto.randomUUID(),
      formatDate: (d, _z, f) => { const s = ymd(d); return f === "yyyy-MM-dd" ? s.slice(0, 10) : s.slice(0, 19); },
      parseDate: (s) => new Date(s.length > 10 ? `${s}-05:00` : `${s}T05:00:00Z`),
    },
    HtmlService: { createHtmlOutput: (html) => { const o = { html, setTitle: () => o, addMetaTag: () => o, setXFrameOptionsMode: (m) => ((o.frame = m), o) }; return o; }, XFrameOptionsMode: { ALLOWALL: "ALLOWALL" } },
    SpreadsheetApp: {
      flush: () => undefined,
      ProtectionType: { SHEET: "SHEET", RANGE: "RANGE" },
      CopyPasteType: { PASTE_FORMAT: "PASTE_FORMAT" },
      openById: (id) => {
        denied("SpreadsheetApp");
        const b = world.files[id];
        if (!b || b.excel) throw new Error(`Service Spreadsheets failed while accessing document with id ${id}.`);
        if (b.people && !b.people.includes(email)) throw new Error("No tienes permiso para acceder al documento solicitado.");
        const createTextFinder = (t) => ({ replaceAllWith: (to) => { let n = 0; for (const sh of b.sheets) for (const [k, v] of sh.cells) if (typeof v.v === "string" && v.v.includes(t)) { sh.cells.set(k, { v: v.v.split(t).join(to) }); n++; } if (n) bump(b, email); return n; } });
        return { __b: b, getName: () => b.title, getSpreadsheetTimeZone: () => "America/Bogota", getSpreadsheetLocale: () => "es_CO", getSheets: () => b.sheets.map(sheetApi), deleteSheet: (h) => void (b.sheets = b.sheets.filter((x) => x.gid !== h.getSheetId())), createTextFinder };
      },
    },
    DocumentApp: {
      openById: (id) => {
        denied("Docs");
        const f = world.files[id];
        if (!f || f.doc === undefined) throw new Error("Documento no encontrado");
        const part = { findText: (re) => (new RegExp(re).test(f.doc) ? {} : null), replaceText: (re, to) => { f.doc = f.doc.replace(new RegExp(re, "g"), to); bump(f, email); } };
        return { getBody: () => part, getHeader: () => null, getFooter: () => null, saveAndClose: () => undefined };
      },
    },
    DriveApp: { getFileById: (id) => { denied("Drive"); const f = world.files[id]; if (f?.office) return { getAs: (type) => { if (type !== "application/pdf") throw new Error(`No es posible realizar la conversión a ${type}.`); return { getBytes: () => signed(f.office) }; } }; if (!f?.xlsx && !f?.bytes) throw new Error("No se encontró el elemento"); return { getBlob: () => ({ getBytes: () => signed(f.xlsx ?? f.bytes) }) }; } },
    Drive: driveApi(email, denied),
    Calendar: {
      Events: { list: (_c, o) => { denied("Calendar"); if (p.noAdvanced) throw new Error("Google Calendar API has not been used in project"); return { items: p.events.filter((e) => Date.parse(e.start.dateTime ?? `${e.start.date}T05:00:00Z`) < Date.parse(o.timeMax) && Date.parse(e.end.dateTime ?? `${e.end.date}T05:00:00Z`) > Date.parse(o.timeMin)) }; } },
    },
    CalendarApp: {
      getDefaultCalendar: () => { denied("Calendar"); return { getTimeZone: () => "America/Bogota", getEvents: (a, b) => p.events.filter((e) => e.start.dateTime && Date.parse(e.start.dateTime) < b && Date.parse(e.end.dateTime) > a).map((e) => ({ getId: () => e.id, getTitle: () => e.summary, getMyStatus: () => "YES", isAllDayEvent: () => false, getLocation: () => e.location ?? "", getStartTime: () => new Date(e.start.dateTime), getEndTime: () => new Date(e.end.dateTime), isRecurringEvent: () => Boolean(e.recurringEventId), getCreators: () => [e.organizer?.email], getGuestList: () => e.attendees ?? [], getDescription: () => e.description ?? "" })) }; },
    },
    Gmail: {
      Users: { Messages: {
        list: (_me, o) => { denied("Gmail"); if (o.q) throw new Error("Metadata scope does not support 'q' parameter"); const all = box(o.labelIds[0]); const from = Number(o.pageToken ?? 0); p.mailCalls = (p.mailCalls ?? 0) + 1; return { messages: all.slice(from, from + o.maxResults).map((m) => ({ id: m.id })), nextPageToken: from + o.maxResults < all.length ? String(from + o.maxResults) : undefined }; },
        get: (_me, id, o) => { if (o.format === "full") throw new Error("Metadata scope doesn't allow format FULL"); p.mailCalls = (p.mailCalls ?? 0) + 1; const m = p.mail.find((x) => x.id === id); return { id: m.id, threadId: m.thread ?? m.id, internalDate: String(m.at), labelIds: m.labels ?? (m.box === "sent" ? ["SENT"] : ["INBOX"]), snippet: m.body, payload: { headers: [{ name: "Subject", value: m.subject }, { name: "From", value: m.from ?? "" }, { name: "To", value: m.to ?? "" }, ...Object.entries(m.headers ?? {}).map(([name, value]) => ({ name, value }))] } }; },
        send: (res) => {
          if (p.scopes.GmailSend === false) throw new Error("Request had insufficient authentication scopes.");
          const raw = Buffer.from(res.raw, "base64url").toString("utf8");
          const [head] = raw.split("\r\n\r\n");
          const h = Object.fromEntries(head.split("\r\n").map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).trim()]));
          const subject = Buffer.from(/=\?UTF-8\?B\?(.*)\?=/.exec(h.subject)?.[1] ?? "", "base64").toString("utf8");
          // Un alias que la persona no tiene en «Enviar como»: Gmail usa su dirección.
          const from = h.from && (p.aliases ?? []).includes(h.from) ? h.from : email;
          const id = `enviado${(world.sent ??= []).length + 1}`;
          p.mail.push({ id, thread: id, box: "sent", at: Date.now() + p.offset, subject, to: h.to, from, headers: { "X-Linky-Clave": h["x-linky-clave"] } });
          world.sent.push({ from: email, as: from, to: h.to, cc: h.cc ?? "", subject, raw });
          if (world.dropNext) { world.dropNext = false; world.net = "pierde"; }
          return { id, threadId: id };
        },
      },
      Labels: { list: () => ({ labels: (p.labels ?? []).map((l) => ({ ...l, type: "user" })) }) },
      },
    },
  };
  p.ctx = vm.createContext(sandbox);
  vm.runInContext(`(function(){const D=Date;globalThis.Date=class extends D{constructor(...a){a.length?super(...a):super(globalThis.__now())}static now(){return globalThis.__now()}}})()`, Object.assign(p.ctx, { __now: now }));
  vm.runInContext(code, p.ctx, { filename: "Puente.gs" });
  return p;
}

const strip = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, " ").trim();
const ops = {
  file: ({ id, title, sheets, people, excel, xlsx, readers, mime, owner }) => { const b = { title, people, excel, readers, mime, owner, revisions: [] }; b.sheets = (sheets ?? []).map((s) => new Sheet(b, s)); if (xlsx) save(b, Buffer.from(xlsx, "base64"), "Persona Líder"); world.files[id] = b; },
  // Un Excel en Drive: lo que tiene ahora y sus versiones; otra persona lo guarda; Drive guarda otra cosa en la siguiente subida.
  /** Un archivo o una carpeta de Drive (los Docs llevan su texto). */
  item: ({ id, title, folder, doc, parents, people, readers, mime, owner, bytes, office }) => { world.files[id] = { title, folder: Boolean(folder), doc, parents: parents ?? [], people, readers, mime, owner, perms: [], revisions: [], version: 1, ...(bytes ? { bytes: Buffer.from(bytes, "base64") } : {}), ...(office ? { office: Buffer.from(office, "base64") } : {}) }; },
  /** El contenido de un archivo de Drive, lo que tuvo antes y cuántas búsquedas van. */
  content: ({ id }) => { const f = world.files[id]; return { bytes: f.bytes?.toString("base64"), previous: (f.previous ?? []).map((b) => Buffer.from(b).toString("base64")) }; },
  lists: () => world.lists ?? 0,
  readers: ({ id, readers }) => { world.files[id].readers = readers; },
  /** Cómo quedó un archivo de Drive (sin los bytes). */
  look: ({ id }) => { const f = world.files[id]; return f && { title: f.title, parents: f.parents ?? [], version: f.version ?? 1, doc: f.doc, perms: (f.perms ?? []).map((x) => ({ correo: x.emailAddress, rol: x.role, aviso: x.aviso })), app: f.app ?? {}, size: f.bytes?.length ?? 0, mime: f.mime }; },
  /** Lo que hay en una carpeta. */
  children: ({ id }) => Object.entries(world.files).filter(([, f]) => (f.parents ?? []).includes(id)).map(([fid, f]) => ({ id: fid, title: f.title, mime: f.mime, size: f.bytes?.length ?? 0, bytes: f.bytes ? Buffer.from(f.bytes).toString("base64") : undefined })),
  /** Alguien cambia un archivo desde Google (su versión sube). */
  touch: ({ id, by }) => bump(world.files[id], by ?? "otra@persona.co"),
  sent: () => (world.sent ?? []).map((m) => ({ ...m })),
  drive: ({ id }) => { const f = world.files[id]; return { xlsx: f.xlsx.toString("base64"), md5: md5(f.xlsx), revisions: f.revisions.map((r) => ({ ...r })), uploads: world.uploads ?? 0 }; },
  driveSave: ({ id, xlsx, by }) => save(world.files[id], Buffer.from(xlsx, "base64"), by),
  driveNext: ({ mangle, saveAfter }) => { world.mangle = mangle ? Buffer.from(mangle, "base64") : undefined; world.saveAfter = saveAfter ? { bytes: Buffer.from(saveAfter.xlsx, "base64"), by: saveAfter.by } : undefined; },
  person: ({ email, ...rest }) => { const p = person(email); Object.assign(p, rest); },
  open: ({ email, url }) => { const q = new URL(url).searchParams; p0(email); return strip(vm.runInContext("doGet", person(email).ctx)({ parameter: Object.fromEntries(q) }).html); },
  // La página tal como la entrega Google, y una función del script llamada desde ella (google.script.run).
  page: ({ email, url }) => { p0(email); const o = vm.runInContext("doGet", person(email).ctx)({ parameter: Object.fromEntries(new URL(url).searchParams) }); return { html: o.html, frame: o.frame ?? "DEFAULT" }; },
  run: ({ email, fn, args }) => { if (fn.endsWith("_")) throw new Error("privada"); p0(email); return vm.runInContext(fn, person(email).ctx)(...args); },
  // Pasa el minuto: corre el activador de la persona, si lo tiene. El tiempo del script vuelve al real.
  tick: ({ email, skip = 0 }) => { const p = person(email); p.offset = skip; world.slept = 0; const n = p.triggers.length; for (const t of [...p.triggers]) vm.runInContext(t.fn, p.ctx)(); return n; },
  state: ({ email }) => { const p = person(email); return { props: { ...p.props }, triggers: p.triggers.length, slept: world.slept ?? 0, mailCalls: p.mailCalls ?? 0 }; },
  world: (patch) => void Object.assign(world, patch),
  log: () => world.log.splice(0),
  put: ({ id, gid, cell, value }) => { const s = world.files[id].sheets.find((x) => x.gid === gid); s.put(...cellAt(cell), value); if (value === "") s.cells.delete(cellAt(cell).join(":")); },
  insertRow: ({ id, gid, before }) => { const s = world.files[id].sheets.find((x) => x.gid === gid); s.cells = new Map([...s.cells].map(([k, v]) => { const [f, c] = k.split(":").map(Number); return [`${f >= before ? f + 1 : f}:${c}`, v]; })); },
  sheets: ({ id }) => world.files[id].sheets.map((x) => ({ gid: x.gid, name: x.name })),
  read: ({ id, gid }) => { const s = world.files[id].sheets.find((x) => x.gid === gid); return { cells: Object.fromEntries([...s.cells].map(([k, v]) => [a1(...k.split(":").map(Number)), v.formula ?? (isDate(v.v) ? { fecha: ymd(v.v).slice(0, 10) } : v.v)])), formats: s.formats, conditional: s.conditional, merges: s.merges, sheets: world.files[id].sheets.length, looks: Object.fromEntries([...s.looks].filter(([, l]) => l)) }; },
};
function p0(email) { person(email).offset = 0; }

parentPort.on("message", ({ n, op, input }) => {
  try {
    parentPort.postMessage({ n, value: ops[op](input ?? {}) });
  } catch (e) {
    parentPort.postMessage({ n, error: String(e?.stack ?? e) });
  }
});
