/** PDF por páginas: cada una se dibuja al acercarse a ella, con su texto encima para elegirlo, copiarlo y buscarlo. */
import { useEffect, useRef } from "react";
import { MSG } from "../../../../shared/messages";
import { ApiError } from "../../api";
import { getFile } from "../../fileCache";
import { Spinner } from "../../ui/primitives";
import { findIn, fold, mark, reveal } from "./find";
import { keepPlace, onWidth, scaleFor, useGestures, type ViewProps } from "./load";

type Viewport = { width: number; height: number };
type TextItems = { items: Array<{ str?: string }> };
type Page = { getViewport(o: { scale: number }): Viewport; getTextContent(): Promise<TextItems>; render(o: { canvasContext: CanvasRenderingContext2D; viewport: unknown; canvas?: HTMLCanvasElement }): { promise: Promise<void>; cancel(): void }; cleanup(): void };
type Doc = { numPages: number; getPage(n: number): Promise<Page> };
/** Puntos del PDF a píxeles de pantalla: al 100 % mide lo mismo que en papel. */
const PT = 96 / 72;
/** Páginas dibujadas a la vez: las lejanas sueltan su memoria. */
const KEEP = 12;

export function PdfView({ att, data, zoom, onScale, onZoom, onPages, onNotes, onReady, onFail, onMore, handle, preview }: ViewProps & { data?: () => Promise<Uint8Array> }) {
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const waiting = useRef<HTMLDivElement>(null);
  const scale = useRef(1);
  const want = useRef(zoom);
  want.current = zoom;
  const fit = useRef<() => void>(() => undefined);
  useGestures(scroller, scale, onZoom);

  useEffect(() => {
    const [box, root] = [scroller.current!, list.current!];
    let alive = true;
    let task: { destroy(): Promise<void> } | null = null;
    let doc: Doc | null = null;
    type Slot = { el: HTMLElement; w: number; h: number; drawn: number; busy: { cancel(): void } | null; text: Promise<void> | null };
    const slots: Slot[] = [];
    const recent: number[] = [];
    let turn = 0;
    let pdfjs: typeof import("pdfjs-dist") | null = null;

    const size = (s: Slot) => {
      s.el.style.width = `${s.w * scale.current}px`;
      s.el.style.height = `${s.h * scale.current}px`;
      s.el.style.setProperty("--total-scale-factor", String(scale.current * PT));
    };
    const apply = () => {
      const w = Math.max(1, ...slots.slice(0, 50).map((s) => s.w));
      const k = scaleFor(want.current, w, box.clientWidth - (box.clientWidth < 640 ? 16 : 48));
      keepPlace(box, scale.current, k, () => {
        scale.current = k;
        slots.forEach(size);
      });
      onScale(k);
      draw();
    };
    fit.current = () => {
      if (slots.length) apply();
    };

    let timer = 0;
    const draw = () => {
      clearTimeout(timer);
      // Mientras se pellizca o se corre rápido se ve lo ya dibujado; al parar, se dibuja nítido.
      timer = window.setTimeout(() => {
        const v = box.getBoundingClientRect();
        for (const [i, s] of slots.entries()) {
          const r = s.el.getBoundingClientRect();
          if (r.bottom > v.top - 600 && r.top < v.bottom + 900) void show(i);
        }
      }, 60);
    };
    const show = async (i: number) => {
      const s = slots[i];
      const k = scale.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (!doc || s.drawn === k) return;
      s.drawn = k;
      s.busy?.cancel();
      const mine = ++turn;
      const page = await doc.getPage(i + 1).catch(() => null);
      if (!alive || !page || s.drawn !== k) return;
      // Un lienzo enorme no lo dibuja ningún navegador: se limita y se estira.
      const full = page.getViewport({ scale: k * PT * dpr });
      const cap = Math.min(1, Math.sqrt(24_000_000 / (full.width * full.height)));
      const vp = page.getViewport({ scale: k * PT * dpr * cap });
      const c = document.createElement("canvas");
      c.width = vp.width;
      c.height = vp.height;
      const t = page.render({ canvasContext: c.getContext("2d")!, viewport: vp, canvas: c });
      s.busy = t;
      const ok = await t.promise.then(() => true, () => false);
      if (!alive || !ok || s.drawn !== k) return;
      s.el.querySelector("canvas")?.remove();
      s.el.prepend(c);
      s.el.classList.add("is-drawn");
      if (mine && i === 0) {
        if (waiting.current) waiting.current.hidden = true;
        onReady();
      }
      if (!preview) void layer(i);
      const at = recent.indexOf(i);
      if (at >= 0) recent.splice(at, 1);
      recent.push(i);
      while (recent.length > KEEP) {
        const old = slots[recent.shift()!];
        old.el.querySelector("canvas")?.remove();
        old.drawn = 0;
      }
    };
    /** El texto de la página, invisible y en su sitio. */
    const layer = (i: number): Promise<void> => {
      const s = slots[i];
      s.text ??= (async () => {
        const page = await doc!.getPage(i + 1);
        const t = document.createElement("div");
        t.className = "textLayer";
        s.el.append(t);
        const vp = page.getViewport({ scale: PT });
        await new pdfjs!.TextLayer({ textContentSource: (await page.getTextContent()) as never, container: t, viewport: vp as never }).render();
        if (alive) onMore();
      })().catch(() => undefined);
      return s.text;
    };

    let at = 1;
    const tell = () => onPages({ at, of: slots.length, unit: "Página" });
    const scrolled = () => {
      const mid = box.getBoundingClientRect().top + box.clientHeight * 0.35;
      let n = slots.findIndex((s) => s.el.getBoundingClientRect().bottom > mid);
      if (n < 0) n = slots.length - 1;
      if (n + 1 !== at) {
        at = n + 1;
        tell();
      }
      draw();
    };
    box.addEventListener("scroll", scrolled, { passive: true });
    const off = onWidth(box, () => fit.current());

    void (async () => {
      try {
        pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        // Copia de los bytes: pdf.js se queda con el búfer y la caché debe seguir intacta.
        const bytes = data ? await data() : new Uint8Array(await (await getFile(att.id)).blob.arrayBuffer());
        const opened = pdfjs.getDocument({ data: bytes, enableXfa: false, cMapUrl: "/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/" });
        task = opened;
        doc = (await opened.promise) as unknown as Doc;
        if (!alive) return;
        const first = (await doc.getPage(1)).getViewport({ scale: PT });
        for (let i = 0; i < (preview ? 1 : doc.numPages); i++) {
          const el = document.createElement("div");
          el.className = "v-pdf__page";
          el.dataset.page = String(i + 1);
          el.setAttribute("role", "group");
          el.setAttribute("aria-label", `Página ${i + 1}`);
          slots.push({ el, w: first.width, h: first.height, drawn: 0, busy: null, text: null });
        }
        root.append(...slots.map((s) => s.el));
        apply();
        tell();
        // El tamaño de las demás páginas llega después: casi siempre es el mismo.
        for (let i = 1; i < slots.length && alive; i++) {
          const vp = (await doc.getPage(i + 1).catch(() => null))?.getViewport({ scale: PT });
          if (vp && (Math.abs(vp.width - slots[i].w) > 1 || Math.abs(vp.height - slots[i].h) > 1)) {
            Object.assign(slots[i], { w: vp.width, h: vp.height });
            size(slots[i]);
          }
        }
      } catch (e) {
        if (!alive) return;
        const locked = (e as Error)?.name === "PasswordException";
        const reason = locked ? "Este PDF tiene contraseña. Descárgalo y ábrelo con ella." : e instanceof ApiError ? e.message : MSG.fileOpen;
        if (slots.length) onNotes([reason]);
        else onFail(reason);
      }
    })();

    // Se busca en el texto de todas las páginas; cada una se marca cuando está a la vista.
    let query = "";
    let hits: Array<{ page: number; nth: number }> = [];
    const texts = new Map<number, string>();
    const ranges = () => slots.map((s, i) => (hits.some((h) => h.page === i) ? findIn([s.el.querySelector(".textLayer")], query, 2000, true) : []));
    handle.current = {
      scroller: () => box,
      goTo: (n) => slots[Math.max(0, n - 1)]?.el.scrollIntoView({ block: "start" }),
      find: async (q) => {
        query = q;
        const f = fold(q.trim());
        const found: typeof hits = [];
        for (let i = 0; i < slots.length && alive && query === q && f; i++) {
          if (!texts.has(i)) texts.set(i, fold((await (await doc!.getPage(i + 1)).getTextContent()).items.map((t) => t.str ?? "").join("")));
          const text = texts.get(i)!;
          for (let p = text.indexOf(f), nth = 0; p >= 0 && found.length < 2000; p = text.indexOf(f, p + f.length)) found.push({ page: i, nth: nth++ });
        }
        hits = found;
        return { n: hits.length, more: hits.length >= 2000 };
      },
      show: async (n) => {
        const h = hits[n];
        if (!h) {
          if (n < 0) hits = [];
          return mark([], -1);
        }
        const el = slots[h.page].el;
        const [a, v] = [el.getBoundingClientRect(), box.getBoundingClientRect()];
        if (a.bottom < v.top + 40 || a.top > v.bottom - 40) el.scrollIntoView({ block: "start" });
        await layer(h.page);
        const by = ranges();
        const mine = by[h.page][h.nth];
        mark(by.flat(), by.slice(0, h.page).reduce((s, r) => s + r.length, 0) + h.nth);
        if (mine) reveal(box, mine);
      },
    };
    return () => {
      alive = false;
      clearTimeout(timer);
      off();
      box.removeEventListener("scroll", scrolled);
      mark([], -1);
      root.replaceChildren();
      handle.current = {};
      // La tarea de carga es la que libera el documento y su lector.
      void task?.destroy().catch(() => undefined);
    };
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fit.current();
  }, [zoom]);

  return (
    <div className="v-scroll v-pdf" ref={scroller} tabIndex={0} role="region" aria-label={att.name}>
      <div ref={waiting} className="v-wait">
        <Spinner size={26} />
      </div>
      <div className="v-pdf__pages" ref={list} />
    </div>
  );
}
