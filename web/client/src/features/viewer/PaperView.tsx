/** Word por páginas y PowerPoint por láminas: hojas de papel una debajo de otra, con su tamaño real y el zoom de la barra. */
import { useEffect, useRef } from "react";
import type { Slide, SlidesPart } from "../../../../shared/fileView";
import { ApiError } from "../../api";
import { MSG } from "../../../../shared/messages";
import { Spinner } from "../../ui/primitives";
import { findIn, mark, reveal } from "./find";
import { eachPart, keepPlace, mediaOf, onWidth, scaleFor, useGestures, type ViewProps } from "./load";
import { Painter, paperRoot } from "./nodes";
import { Pager } from "./paginate";

const SLIDE_CSS = `
.tag{position:absolute;left:8px;top:8px;padding:2px 8px;border-radius:6px;background:#1b2430;color:#fff;font:600 12px/1.5 Arial,sans-serif;z-index:5}
.say{margin:8px auto 0;width:calc(var(--w)*var(--k)*1px);max-width:100%;font:13px/1.5 "Segoe UI",Arial,sans-serif;color:var(--text-2)}
.say summary{cursor:pointer;width:fit-content;padding:2px 0;color:var(--text-3)}
.say p{margin:4px 0 0}
`;

export function PaperView({ att, zoom, onScale, onZoom, onPages, onNotes, onReady, onFail, onMore, handle, preview }: ViewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const loading = useRef<HTMLDivElement>(null);
  const scale = useRef(1);
  const width = useRef(816);
  const want = useRef(zoom);
  want.current = zoom;
  const fit = useRef<() => void>(() => undefined);
  useGestures(scroller, scale, onZoom);

  useEffect(() => {
    const [box, out] = [scroller.current!, host.current!];
    const stop = new AbortController();
    const media = mediaOf(att.id, stop.signal);
    const paint = new Painter(media.get);
    // En la miniatura solo cuenta la primera hoja: las demás no se muestran y se deja de armar apenas está.
    const root = paperRoot(out, paint, SLIDE_CSS + (preview ? ".frame~.frame,.say{display:none}.frame{margin:0 auto}" : ""));
    let unit = "Página";
    let total = 0;
    let more = true;
    let ready = false;
    const frames = () => [...root.querySelectorAll<HTMLElement>(".frame")];

    const apply = () => {
      const k = scaleFor(want.current, width.current, box.clientWidth - (box.clientWidth < 640 ? 16 : 48));
      keepPlace(box, scale.current, k, () => {
        scale.current = k;
        out.style.setProperty("--k", String(k));
      });
      onScale(k);
    };
    fit.current = apply;
    const off = onWidth(box, apply);

    let at = 1;
    const tell = () => onPages(total ? { at, of: total, unit, more } : null);
    const watch = () => {
      const top = box.getBoundingClientRect().top + box.clientHeight * 0.35;
      const list = frames();
      let [lo, hi] = [0, list.length - 1];
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (list[mid].getBoundingClientRect().top <= top) lo = mid;
        else hi = mid - 1;
      }
      if (lo + 1 !== at) {
        at = lo + 1;
        tell();
      }
    };
    box.addEventListener("scroll", watch, { passive: true });
    const shown = () => {
      if (ready) return;
      ready = true;
      if (loading.current) loading.current.hidden = true;
      onReady();
    };

    const pager = new Pager(root, paint, (n) => {
      total = n;
      tell();
      if (n > 1) shown();
      if (n > 1 && preview) {
        pager.stop();
        stop.abort();
      }
    });
    const slide = (s: Slide, p: SlidesPart, i: number) => {
      const frame = document.createElement("div");
      frame.className = "frame done";
      frame.style.setProperty("--w", String(p.w));
      frame.style.setProperty("--h", String(p.h));
      frame.dataset.page = String(i + 1);
      frame.setAttribute("role", "group");
      frame.setAttribute("aria-label", `Lámina ${i + 1}${s.title ? `: ${s.title}` : ""}`);
      const sheet = document.createElement("div");
      sheet.className = "sheet slide";
      for (const n of [...s.background, ...s.body]) paint.build(n, sheet);
      if (s.hidden) {
        const t = document.createElement("span");
        t.className = "tag";
        t.textContent = "Lámina oculta";
        sheet.append(t);
      }
      frame.append(sheet);
      root.append(frame);
      if (s.notes) {
        const d = document.createElement("details");
        d.className = "say more";
        d.style.setProperty("--w", String(p.w));
        const h = document.createElement("summary");
        h.textContent = "Notas del orador";
        d.append(h, ...s.notes.split("\n").map((l) => Object.assign(document.createElement("p"), { textContent: l })));
        root.append(d);
      }
    };

    void eachPart(att.id, stop.signal, async (p, i) => {
      if (p.kind === "none") {
        if (ready) onNotes([p.reason]);
        else onFail(p.reason);
        return false;
      }
      if (p.kind !== "doc" && p.kind !== "slides") return false;
      if (p.notes?.length) onNotes(p.notes);
      paint.addStyles(p.styles);
      if (p.kind === "slides") {
        unit = "Lámina";
        width.current = p.w;
        if (!i) apply();
        const from = root.querySelectorAll(".frame").length;
        (preview ? p.slides.slice(0, 1) : p.slides).forEach((s, j) => slide(s, p, from + j));
        total = from + p.slides.length;
        more = p.more;
        tell();
        shown();
        if (preview) return false;
      } else {
        const first = p.items.find((x) => "s" in x);
        if (!i && first && "s" in first) {
          width.current = first.s.w;
          apply();
        }
        await pager.add(p.items);
        if (preview && stop.signal.aborted) {
          shown();
          return false;
        }
        if (!p.more && !stop.signal.aborted) pager.finish();
        more = p.more;
        tell();
        shown();
      }
      onMore();
    }).catch((e: unknown) => {
      if (stop.signal.aborted) return;
      const reason = e instanceof ApiError ? e.message : MSG.fileOpen;
      if (ready) onNotes([reason]);
      else onFail(reason);
    });

    let hits: Range[] = [];
    handle.current = {
      scroller: () => box,
      find: (q) => ({ n: (hits = findIn([root], q)).length }),
      show: (n) => {
        if (n < 0) hits = [];
        mark(hits, n);
        if (hits[n]) reveal(box, hits[n]);
      },
      goTo: (n) => frames()[Math.max(0, n - 1)]?.scrollIntoView({ block: "start" }),
    };
    // Los enlaces internos (una tabla de contenido) llevan a su título.
    const jump = (e: Event) => {
      const to = (e.composedPath()[0] as Element | undefined)?.closest?.<HTMLElement>("[data-to]")?.dataset.to;
      if (to) [...root.querySelectorAll<HTMLElement>("[data-at]")].find((x) => x.dataset.at === to)?.scrollIntoView({ block: "center" });
    };
    root.addEventListener("click", jump);
    return () => {
      stop.abort();
      pager.stop();
      off();
      box.removeEventListener("scroll", watch);
      mark([], -1);
      media.free();
      handle.current = {};
    };
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fit.current();
  }, [zoom]);

  return (
    <div className="v-scroll v-paper" ref={scroller} tabIndex={0} role="region" aria-label={att.name}>
      <div ref={loading} className="v-wait">
        <Spinner size={26} />
      </div>
      <div ref={host} className="v-paper__host" />
    </div>
  );
}
