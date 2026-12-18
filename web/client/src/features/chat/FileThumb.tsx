/**
 * Miniatura viva de un archivo en el chat: la primera página de un PDF o un Word, la primera lámina, las primeras filas de una hoja,
 * las primeras líneas de un texto, la imagen o la página web. Se dibuja con las mismas vistas del visor (lo que se ve es el archivo
 * real) en modo miniatura: solo la primera parte, sin texto que elegir, sin foco ni clics, en un recuadro de tamaño fijo.
 *
 * Para no frenar el chat: se arma cuando se acerca a la pantalla y una sola vez (queda armada aunque se aleje), de a dos a la vez, y
 * una página web va en su marco aislado de siempre, quieta y sin desenfoques (?ligera=1).
 */
import { memo, useEffect, useRef, useState, type RefObject } from "react";
import type { Attachment } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon, kindIcon } from "../../ui/icons";
import { GridView } from "../viewer/GridView";
import { PaperView } from "../viewer/PaperView";
import { PdfView } from "../viewer/PdfView";
import { MailView, TextView } from "../viewer/PlainViews";
import type { ViewHandle, ViewProps, Zoom } from "../viewer/load";
import "../../styles/viewer.css";

export type ThumbSize = "card" | "tile" | "chip";
type Look = "image" | "pdf" | "paper" | "grid" | "text" | "mail" | "web" | "icon";
const ext = (n: string) => /\.([a-z0-9]{1,8})$/i.exec(n)?.[1].toLowerCase() ?? "";

/** Qué se dibuja de cada archivo; lo que no tiene una primera página (audio, video, Apple) va con su ícono. */
export function lookOf(a: Attachment): Look {
  if (a.kind === "image") return /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon)$/.test(a.mediaType) ? "image" : "icon";
  if (a.kind === "pdf") return "pdf";
  if (a.kind === "audio" || a.kind === "video" || a.mediaType.startsWith("application/vnd.apple.")) return "icon";
  if (a.kind === "email") return "mail";
  if (a.kind === "sheet" || /^text\/(csv|tab-separated-values)$/.test(a.mediaType) || /^(csv|tsv)$/.test(ext(a.name))) return "grid";
  if (a.kind === "html" || /^html?$/.test(ext(a.name))) return "web";
  if (a.kind === "text") return "text";
  return "paper";
}

// ---- de a dos a la vez: las demás esperan su turno
const MAX_BUSY = 2;
/** Una miniatura que no termina en este tiempo deja pasar a la siguiente (sigue armándose por su cuenta). */
const TURN_MS = 6_000;
let busy = 0;
const waiting: Array<() => void> = [];
function turn(): Promise<() => void> {
  return new Promise((resolve) => {
    const go = () => {
      busy++;
      let done = false;
      const release = () => {
        if (done) return;
        done = true;
        busy--;
        waiting.shift()?.();
      };
      setTimeout(release, TURN_MS);
      resolve(release);
    };
    if (busy < MAX_BUSY) go();
    else waiting.push(go);
  });
}

/** Lo que tiene que quedarse cerca de la pantalla para armarse: así no se arman las que pasan de largo al abrir un chat o al correr. */
const SETTLE_MS = 300;

/** Se arma cuando está cerca de verse un momento; ya vista una vez, se queda. */
function useNear(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") return setNear(true);
    let timer = 0;
    const io = new IntersectionObserver(
      (list) => {
        clearTimeout(timer);
        if (list.at(-1)?.isIntersecting) timer = window.setTimeout(() => setNear(true), SETTLE_MS);
      },
      { rootMargin: "300px 0px" },
    );
    io.observe(el);
    return () => {
      clearTimeout(timer);
      io.disconnect();
    };
  }, [ref, near]);
  return near;
}

/** El ancho del recuadro, para dibujar la vista más grande y achicarla. */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => setW(el.clientWidth);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/**
 * En qué ancho se dibuja cada vista antes de achicarla al recuadro. Un texto, como en una ventana chica (no con la letra del tamaño
 * del recuadro). Una página o una lámina se ve entera, más nítida en los recuadros chicos.
 */
const drawWidth = (look: Look, size: ThumbSize, w: number) => (look === "text" || look === "mail" ? w * (size === "card" ? 1.4 : size === "tile" ? 2 : 4) : size === "card" ? (look === "paper" || look === "pdf" ? w * 2 : w) : w * (size === "chip" || look === "paper" || look === "pdf" ? 4 : 1));
/** Una carta (816 × 1056) o una lámina (1280 × 720) entera en el recuadro dibujado: la escala que cabe en los dos sentidos. */
const wholePage = (w: number, h: number, slides: boolean) => Math.max(0.05, slides ? Math.min((h - 16) / 720, (w - 16) / 1280) : Math.min((h - 16) / 1056, (w - 16) / 816));

export const FileThumb = memo(function FileThumb({ att, size }: { att: Attachment; size: ThumbSize }) {
  const look = lookOf(att);
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box);
  const [go, setGo] = useState(false);
  const [state, setState] = useState<"wait" | "ready" | "failed">("wait");
  const release = useRef<(() => void) | null>(null);
  // Un chip no lleva una página web viva: es muy chico y su marco no vale lo que cuesta.
  const live = look !== "icon" && !(size === "chip" && look === "web");

  useEffect(() => {
    if (!near || !live) return;
    let alive = true;
    void turn().then((r) => {
      if (!alive) return r();
      release.current = r;
      setGo(true);
    });
    return () => {
      alive = false;
      release.current?.();
    };
  }, [near, live]);
  const finish = (ok: boolean) => {
    setState(ok ? "ready" : "failed");
    release.current?.();
  };

  const w = useWidth(box);
  const h = box.current?.clientHeight ?? 0;
  const draw = drawWidth(look, size, w);
  const k = w && draw ? w / draw : 1;
  return (
    <div ref={box} className={`thumb thumb--${size} thumb--${look} ${state === "ready" ? "is-ready" : ""}`} aria-hidden="true">
      {(state !== "ready" || !live) && (
        <span className={`thumb__icon att__icon att__icon--${att.kind}`}>
          <Icon name={kindIcon(att.kind)} size={size === "chip" ? 18 : 22} />
        </span>
      )}
      {go && w > 0 && state !== "failed" && (
        <div className="thumb__live" inert style={k !== 1 ? { width: draw, height: h / k, transform: `scale(${k})` } : undefined}>
          <Live att={att} look={look} size={size} zoom={look === "paper" || look === "pdf" ? wholePage(draw, h / k, att.kind === "slides") : undefined} onDone={finish} />
        </div>
      )}
    </div>
  );
});

/** La vista del visor en modo miniatura, o la imagen, o la página en su marco. */
function Live({ att, look, size, zoom: fixed, onDone }: { att: Attachment; look: Look; size: ThumbSize; /** Escala fija de la página; sin ella, al ancho. */ zoom?: number; onDone: (ok: boolean) => void }) {
  const handle = useRef<ViewHandle>({});
  const told = useRef(false);
  const tell = (ok: boolean) => {
    if (told.current) return;
    told.current = true;
    onDone(ok);
  };
  if (look === "image") return <img src={api.fileUrl(att.id)} alt="" decoding="async" loading="lazy" onLoad={() => tell(true)} onError={() => tell(false)} />;
  if (look === "web") return <Page att={att} onLoad={() => tell(true)} />;
  const zoom: Zoom = fixed ?? (look === "grid" ? (size === "card" ? 0.75 : 0.5) : "width");
  const none = () => undefined;
  const props: ViewProps = { att, zoom, preview: true, onScale: none, onZoom: none, onPages: none, onNotes: none, onMore: none, onReady: () => tell(true), onFail: () => tell(false), handle };
  if (look === "pdf") return <PdfView {...props} />;
  if (look === "grid") return <GridView {...props} />;
  if (look === "text") return <TextView {...props} />;
  if (look === "mail") return <MailView {...props} />;
  return <PaperView {...props} />;
}

/** Ancho de pantalla en que se dibuja una página web antes de achicarla al recuadro: el de un portátil. */
const PAGE_W = 1280;

/** Una página web en su marco aislado de siempre, del tamaño de un portátil y achicada al recuadro. */
function Page({ att, onLoad }: { att: Attachment; onLoad: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [k, setK] = useState(0);
  useEffect(() => {
    const el = host.current?.parentElement;
    if (!el) return;
    const fit = () => setK(el.clientWidth / PAGE_W);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={host} className="thumb__page" style={{ width: PAGE_W, height: PAGE_W * 0.625, transform: `scale(${k})` }}>
      {k > 0 && <iframe title={`Miniatura de ${att.name}`} src={api.filePageUrl(att.id, true)} referrerPolicy="no-referrer" tabIndex={-1} onLoad={onLoad} />}
    </div>
  );
}
