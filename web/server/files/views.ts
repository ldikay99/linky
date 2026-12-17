/**
 * Las vistas abiertas: cada archivo que alguien mira se convierte una sola vez en el hilo aislado y sus partes quedan en la
 * memoria del servidor (comprimidas) mientras se usan. Una parte se entrega apenas sale del hilo, sin esperar a las demás. Nada
 * se escribe a disco; al borrar el archivo o al pasar un rato sin uso, se olvida.
 */
import { promisify } from "node:util";
import { gunzip, gzipSync } from "node:zlib";
import type { GridHit, GridRows, NoView, TextPart } from "../../shared/fileView.js";
import { MSG } from "../../shared/messages.js";
import { IsolateError, type Isolate } from "./isolate.js";
import type { JobResult } from "./extract/types.js";
import type { Piece } from "./view/view.js";

const unzip = promisify(gunzip);
const MAX_BYTES = 128 * 1024 * 1024;
const IDLE_MS = 10 * 60_000;
/** Una hoja enorme tarda más que los demás trabajos; igual la primera parte sale en cuanto está. */
const VIEW_MS = 90_000;
const MAX_HITS = 500;

export type ViewReply = { type: string; gzip: boolean; bytes: Uint8Array };
type Source = () => Promise<{ bytes: Uint8Array; ext: string } | null>;
type Session = { parts: Map<string, Piece>; size: number; done: boolean; waiting: Set<() => void>; /** Termina cuando ya salió todo. */ finished: Promise<void>; used: number; last: { sheet: number; block: number } };

const json = (data: unknown): ViewReply => ({ type: "application/json; charset=utf-8", gzip: true, bytes: gzipSync(JSON.stringify(data)) });
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("\u0001", " ").toLowerCase();

export function createViews(isolate: Isolate, now: () => number = Date.now) {
  const sessions = new Map<string, Session>();

  /** Cierra las que nadie usa y, si pesan demasiado entre todas, las más viejas. */
  function tidy(keep: string) {
    let total = 0;
    for (const [k, s] of sessions) {
      if (k !== keep && s.done && now() - s.used > IDLE_MS) sessions.delete(k);
      else total += s.size;
    }
    for (const [k, s] of sessions) {
      if (total <= MAX_BYTES) break;
      if (k === keep || !s.done) continue;
      sessions.delete(k);
      total -= s.size;
    }
  }

  function open(key: string, source: Source): Session {
    const hit = sessions.get(key);
    if (hit) {
      hit.used = now();
      sessions.delete(key);
      sessions.set(key, hit); // la más reciente
      return hit;
    }
    const s: Session = { parts: new Map(), size: 0, done: false, waiting: new Set(), finished: Promise.resolve(), used: now(), last: { sheet: 0, block: -1 } };
    sessions.set(key, s);
    const wake = () => {
      for (const w of [...s.waiting]) w();
    };
    const add = (p: Piece) => {
      s.parts.set(p.key, p);
      s.size += p.bytes.byteLength;
      const m = /^r(\d+)\.(\d+)$/.exec(p.key);
      if (m) s.last = { sheet: Number(m[1]), block: Number(m[2]) };
      wake();
    };
    s.finished = (async () => {
      let reason: string | null = null;
      try {
        const f = await source();
        if (!f) reason = MSG.fileOpen;
        else {
          const r = await isolate.run<JobResult>({ op: "view", bytes: f.bytes, ext: f.ext }, { timeoutMs: VIEW_MS, onPiece: (p) => add(p as Piece) });
          if (!r.ok) reason = r.failure === "heavy" ? MSG.fileViewHeavy : MSG.fileOpen;
        }
      } catch (e) {
        reason = e instanceof IsolateError && e.reason !== "crash" ? MSG.fileViewHeavy : MSG.fileOpen;
      }
      // Si algo falló a mitad, lo que ya salió se queda a la vista y se dice que falta el resto.
      if (reason) {
        const n = [...s.parts.keys()].filter((k) => /^\d+$/.test(k)).length;
        add({ key: String(n), ...json({ kind: "none", reason } satisfies NoView) } as Piece);
      }
      s.done = true;
      wake();
      tidy(key);
      setTimeout(() => tidy(""), IDLE_MS + 1000).unref();
    })();
    return s;
  }

  /** Espera hasta que la parte esté, o se sepa que no existe. */
  async function wait(s: Session, part: string): Promise<Piece | "empty" | null> {
    for (;;) {
      const p = s.parts.get(part);
      if (p) return p;
      const m = /^r(\d+)\.(\d+)$/.exec(part);
      // Las filas salen en orden: si ya pasó de largo, ese bloque no tiene nada escrito.
      if (m && (s.done || s.last.sheet > Number(m[1]) || (s.last.sheet === Number(m[1]) && s.last.block > Number(m[2])))) return "empty";
      if (s.done) return null;
      await new Promise<void>((resolve) => {
        const w = () => {
          s.waiting.delete(w);
          resolve();
        };
        s.waiting.add(w);
      });
    }
  }

  async function part(key: string, name: string, source: Source): Promise<ViewReply | null> {
    const s = open(key, source);
    const p = await wait(s, name);
    return p === "empty" ? json({ rows: [] }) : p;
  }

  /** Busca en todas las filas o líneas, aunque la interfaz no las tenga: [hoja, fila, columna] o [0, línea, 0]. */
  async function find(key: string, text: string, source: Source): Promise<{ hits: GridHit[]; more: boolean }> {
    const q = plain(text.trim());
    if (!q) return { hits: [], more: false };
    const s = open(key, source);
    await s.finished;
    const hits: GridHit[] = [];
    const read = async <T>(p: Piece) => JSON.parse((await unzip(p.bytes)).toString("utf8")) as T;
    const blocks = [...s.parts.values()].flatMap((p) => {
      const m = /^r(\d+)\.(\d+)$/.exec(p.key);
      return m ? [{ p, sheet: Number(m[1]), block: Number(m[2]) }] : [];
    });
    for (const b of blocks.sort((x, y) => x.sheet - y.sheet || x.block - y.block)) {
      for (const [r, , cells] of (await read<GridRows>(b.p)).rows)
        for (const c of cells)
          if (plain(c[2]).includes(q)) {
            if (hits.length >= MAX_HITS) return { hits, more: true };
            hits.push([b.sheet, r, c[0]]);
          }
    }
    if (!blocks.length)
      for (const p of s.parts.values()) {
        if (!p.gzip) continue;
        const t = await read<TextPart>(p);
        if (t.kind !== "text") break;
        for (const [i, l] of t.lines.entries())
          if (plain(l).includes(q)) {
            if (hits.length >= MAX_HITS) return { hits, more: true };
            hits.push([0, t.from + i, 0]);
          }
      }
    return { hits, more: false };
  }

  const forget = (key: string) => void sessions.delete(key);
  const forgetAll = (prefix: string) => {
    for (const k of [...sessions.keys()]) if (k.startsWith(prefix)) sessions.delete(k);
  };
  return { part, find, forget, forgetAll };
}
