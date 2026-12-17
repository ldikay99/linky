/** Imágenes, texto, correos, audio y video, y el contenido de un documento que armó Linky. */
import DOMPurify from "dompurify";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MSG } from "../../../../shared/messages";
import type { MailPart } from "../../../../shared/fileView";
import type { DocIR } from "../../../../shared/documents";
import { ApiError, api } from "../../api";
import { cachedUrl, getFile } from "../../fileCache";
import { Icon } from "../../ui/icons";
import { Markdown } from "../../ui/Markdown";
import { Spinner } from "../../ui/primitives";
import { DocumentView } from "./DocumentView";
import { findIn, mark, reveal } from "./find";
import { clampZoom, eachPart, keepPlace, onWidth, scaleFor, useGestures, type ViewProps } from "./load";

const reasonOf = (e: unknown) => (e instanceof ApiError ? e.message : MSG.fileOpen);

/** Una foto, desde su copia ya descargada o desde la que trae un paquete de Apple. */
export function ImageView({ att, source, zoom, onScale, onZoom, onReady, onFail, handle }: ViewProps & { source?: () => Promise<string> }) {
  const box = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(() => (source ? null : cachedUrl(att.id)));
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [turn, setTurn] = useState(0);
  const scale = useRef(1);
  useGestures(box, scale, onZoom);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    (source ? source().then((u) => (made = u)) : getFile(att.id).then((e) => e.url)).then((u) => alive && setSrc(u), (e) => alive && onFail(reasonOf(e)));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = box.current!;
    const o = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }));
    o.observe(el);
    handle.current = { scroller: () => el, rotate: () => setTurn((t) => (t + 90) % 360) };
    return () => {
      o.disconnect();
      handle.current = {};
    };
  }, [handle]);
  const side = turn % 180 !== 0;
  const [w, h] = natural ? (side ? [natural.h, natural.w] : [natural.w, natural.h]) : [1, 1];
  // Una imagen abre entera: cabe en el ancho y en el alto, sin agrandarse.
  const k = !natural || !room.w ? 1 : zoom === "auto" ? clampZoomDown(Math.min(1, (room.w - 24) / w, (room.h - 24) / h)) : scaleFor(zoom, w, room.w - 24);
  useEffect(() => {
    const el = box.current!;
    keepPlace(el, scale.current, k, () => (scale.current = k));
    onScale(k);
  }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  const drag = useRef<{ x: number; y: number; l: number; t: number } | null>(null);
  return (
    <div
      className="v-scroll v-image"
      ref={box}
      tabIndex={0}
      role="region"
      aria-label={att.name}
      onDoubleClick={() => onZoom(zoom === "auto" ? clampZoom(Math.max(1, k * 2)) : "auto")}
      onPointerDown={(e) => {
        if (e.pointerType !== "mouse" || e.button) return;
        drag.current = { x: e.clientX, y: e.clientY, l: box.current!.scrollLeft, t: box.current!.scrollTop };
        box.current!.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        box.current!.scrollLeft = d.l - e.clientX + d.x;
        box.current!.scrollTop = d.t - e.clientY + d.y;
      }}
      onPointerUp={() => (drag.current = null)}
    >
      {!src && (
        <div className="v-wait">
          <Spinner size={26} />
        </div>
      )}
      {src && (
        <div className="v-image__room" style={{ width: w * k, height: h * k, visibility: natural ? "visible" : "hidden" }}>
          <img
            src={src}
            alt={att.name}
            draggable={false}
            style={natural ? { width: natural.w * k, height: natural.h * k, transform: `translate(-50%, -50%) rotate(${turn}deg)` } : undefined}
            onLoad={(e) => {
              setNatural({ w: e.currentTarget.naturalWidth || 300, h: e.currentTarget.naturalHeight || 300 });
              onReady();
            }}
            onError={() => onFail(MSG.fileOpen)}
          />
        </div>
      )}
    </div>
  );
}
const clampZoomDown = (k: number) => Math.max(0.02, k);

/** Lo común de las vistas de texto: búsqueda en lo dibujado y zoom del navegador. */
function useTextual({ zoom, onScale, onZoom, handle }: ViewProps, paper: number) {
  const box = useRef<HTMLDivElement>(null);
  const [k, setK] = useState(1);
  const scale = useRef(1);
  scale.current = k;
  useGestures(box, scale, onZoom);
  useEffect(() => {
    const el = box.current!;
    const fit = () => {
      const v = typeof zoom === "number" ? zoom : zoom === "auto" ? 1 : Math.max(1, scaleFor("width", paper, el.clientWidth - 24));
      setK(v);
      onScale(v);
    };
    fit();
    return onWidth(el, fit);
  }, [zoom, paper]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let hits: Range[] = [];
    const el = box.current!;
    // Se busca también dentro de una raíz aparte (el cuerpo de un correo).
    const roots = () => [el, ...[...el.querySelectorAll("*")].flatMap((e) => (e.shadowRoot ? [e.shadowRoot] : []))];
    const inner = () => el.querySelector<HTMLElement>(".dv-sheet") ?? el.querySelector<HTMLElement>(".dv") ?? el;
    handle.current = {
      scroller: inner,
      find: (q) => ({ n: (hits = findIn(roots(), q)).length }),
      show: (i) => {
        if (i < 0) hits = [];
        mark(hits, i);
        const r = hits[i];
        if (!r) return;
        (r.startContainer.parentElement?.closest("details") as HTMLDetailsElement | null)?.setAttribute("open", "");
        reveal(inner(), r);
      },
    };
    return () => {
      mark([], -1);
      handle.current = {};
    };
  }, [handle]);
  return { box, k };
}

/** Texto y código con números de línea, por tramos; Markdown, con su formato. */
export function TextView(props: ViewProps) {
  const { att, onReady, onFail, onNotes, onMore, handle } = props;
  const { box, k } = useTextual(props, 900);
  const [parts, setParts] = useState<Array<{ from: number; lines: string[] }> | null>(null);
  const [rich, setRich] = useState<string | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    const all: Array<{ from: number; lines: string[] }> = [];
    void eachPart(att.id, stop.signal, (p, i) => {
      if (p.kind === "none") {
        if (i) onNotes([p.reason]);
        else onFail(p.reason);
        return false;
      }
      if (p.kind !== "text") return false;
      all.push({ from: p.from, lines: p.lines });
      if (!i && !p.more && /^(md|markdown)$/.test(p.language)) setRich(p.lines.join("\n"));
      setParts([...all]);
      if (!i) onReady();
      else onMore();
    }).catch((e) => !stop.signal.aborted && (all.length ? onNotes([reasonOf(e)]) : onFail(reasonOf(e))));
    return () => stop.abort();
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (rich !== null || !parts) return;
    // En un texto largo se busca en el servidor: la pantalla no tiene que tener dibujadas todas las líneas.
    if (parts.length < 4) return;
    const own = handle.current;
    let hits: Array<[number, number, number]> = [];
    let q = "";
    handle.current = {
      ...own,
      find: async (text) => {
        q = text;
        const r = await api.viewFind(att.id, text);
        hits = r.hits;
        return { n: hits.length, more: r.more };
      },
      show: (i) => {
        const line = hits[i] && box.current?.querySelector<HTMLElement>(`[data-line="${hits[i][1]}"]`);
        if (!line) return mark([], -1);
        line.scrollIntoView({ block: "center" });
        const found = findIn([line], q);
        mark(found, 0);
      },
    };
  }, [parts, rich]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="v-scroll v-text" ref={box} tabIndex={0} role="region" aria-label={att.name}>
      {!parts && (
        <div className="v-wait">
          <Spinner size={26} />
        </div>
      )}
      <div style={{ zoom: k }}>
        {rich !== null ? (
          <article className="v-text__rich">
            <Markdown text={rich} />
          </article>
        ) : (
          parts?.map((p) => (
            <pre key={p.from} style={{ containIntrinsicSize: `auto ${p.lines.length * 1.32}rem` }}>
              {p.lines.map((l, i) => (
                <span key={i} className="v-text__line line" data-line={p.from + i}>
                  <span className="v-text__n" aria-hidden="true" data-n={p.from + i + 1} />
                  {l || " "}
                </span>
              ))}
            </pre>
          ))
        )}
      </div>
    </div>
  );
}

const when = (s: string) => {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString("es-CO", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
};

/** Propiedades de estilo que un correo puede usar: las de la letra, los espacios y los bordes. Ninguna pide nada afuera. */
const MAIL_STYLE = /^(color|background(-color)?|font(-(family|size|weight|style))?|text-(align|decoration|indent|transform)|line-height|letter-spacing|vertical-align|white-space|word-break|(margin|padding)(-(top|right|bottom|left))?|border(-(top|right|bottom|left|collapse|spacing|color|style|width|radius))*|(max-|min-)?(width|height)|display|list-style(-type)?)$/;

/** Un correo con su cuerpo como llegó, sin scripts y sin las imágenes que avisan a quien lo mandó que se abrió. */
export function MailView(props: ViewProps) {
  const { att, onReady, onFail, onNotes } = props;
  const { box, k } = useTextual(props, 800);
  const body = useRef<HTMLDivElement>(null);
  const [mail, setMail] = useState<MailPart | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    void eachPart(att.id, stop.signal, (p) => {
      if (p.kind !== "mail") return onFail(p.kind === "none" ? p.reason : MSG.fileOpen);
      setMail(p);
      onReady();
    }).catch((e) => !stop.signal.aborted && onFail(reasonOf(e)));
    return () => stop.abort();
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!mail?.html || !body.current) return;
    // Se lee en un documento inerte: los estilos en línea pasan a un atributo propio y se aplican luego uno por uno.
    const doc = new DOMParser().parseFromString(mail.html!, "text/html");
    let blocked = 0;
    for (const e of doc.querySelectorAll("[style]")) e.setAttribute("data-css", e.getAttribute("style")!);
    for (const e of doc.querySelectorAll("img")) {
      if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(e.getAttribute("src") ?? "")) continue;
      if (/^https?:/i.test(e.getAttribute("src") ?? "")) blocked++;
      e.remove();
    }
    const clean = DOMPurify.sanitize(doc.body, { RETURN_DOM_FRAGMENT: true, USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input", "button", "select", "textarea", "iframe", "object", "embed", "video", "audio", "source"], FORBID_ATTR: ["style", "class", "id", "srcset", "background"], ADD_ATTR: ["data-css"], ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|data:image\/(?:png|jpeg|gif|webp);base64,)/i });
    if (!clean) return;
    for (const e of clean.querySelectorAll<HTMLElement>("[data-css]")) {
      for (const rule of e.dataset.css!.split(";")) {
        const i = rule.indexOf(":");
        const [name, value] = [rule.slice(0, i).trim().toLowerCase(), rule.slice(i + 1).trim()];
        if (i > 0 && MAIL_STYLE.test(name) && !/url\(|expression|[<>\\]/i.test(value)) e.style.setProperty(name, value.replace(/!important/i, ""));
      }
      e.removeAttribute("data-css");
    }
    for (const a of clean.querySelectorAll("a")) {
      a.target = "_blank";
      a.rel = "noopener noreferrer nofollow";
    }
    const root = body.current.shadowRoot ?? body.current.attachShadow({ mode: "open" });
    const base = new CSSStyleSheet();
    base.replaceSync(":host{display:block;overflow-wrap:break-word;color:#1b2430;font:15px/1.5 Arial,sans-serif}img{max-width:100%;height:auto}table{max-width:100%}blockquote{margin:0 0 0 .8em;padding-left:.8em;border-left:2px solid #c9ced6}a{color:#0b57d0}::highlight(linky-find){background-color:#ffe08a;color:#1b2430}::highlight(linky-find-on){background-color:#ff9f1c;color:#1b2430}");
    root.adoptedStyleSheets = [base];
    root.replaceChildren(clean);
    if (blocked) onNotes([`${blocked === 1 ? "Una imagen del correo está" : `${blocked} imágenes del correo están`} en internet y no se ${blocked === 1 ? "carga" : "cargan"}.`]);
  }, [mail]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="v-scroll v-mail" ref={box} tabIndex={0} role="region" aria-label={att.name}>
      {!mail ? (
        <div className="v-wait">
          <Spinner size={26} />
        </div>
      ) : (
        <article className="v-mail__paper" style={{ zoom: k }}>
          <h2>{mail.head.find(([n]) => n === "Asunto")?.[1] || "(sin asunto)"}</h2>
          <dl>
            {mail.head
              .filter(([n]) => n !== "Asunto")
              .map(([n, v]) => (
                <div key={n}>
                  <dt>{n}</dt>
                  <dd>{n === "Fecha" ? when(v) : v}</dd>
                </div>
              ))}
          </dl>
          {mail.files.length > 0 && (
            <ul className="v-mail__files" aria-label="Adjuntos del correo">
              {mail.files.map((f, i) => (
                <li key={i}>
                  <Icon name="paperclip" size={13} />
                  {f.name}
                </li>
              ))}
            </ul>
          )}
          {mail.html ? <div ref={body} className="v-mail__body" /> : <pre className="v-mail__body">{mail.text}</pre>}
        </article>
      )}
    </div>
  );
}

/** Audio y video: con los controles del navegador, desde la copia que ya se descargó. */
export function MediaView({ att, onReady, onFail, handle }: ViewProps) {
  const [src, setSrc] = useState<string | null>(() => cachedUrl(att.id));
  useEffect(() => {
    let alive = true;
    handle.current = {};
    void getFile(att.id).then(
      (e) => {
        if (!alive) return;
        setSrc(e.url);
        onReady();
      },
      (e) => alive && onFail(reasonOf(e)),
    );
    return () => {
      alive = false;
    };
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!src)
    return (
      <div className="v-wait">
        <Spinner size={26} />
      </div>
    );
  const bad = () => onFail("Tu navegador no reproduce este formato. Descárgalo para abrirlo.");
  return (
    <div className="v-media">
      {att.kind === "video" ? <video src={src} controls preload="metadata" playsInline aria-label={att.name} onError={bad} /> : <audio src={src} controls preload="metadata" aria-label={att.name} onError={bad} />}
    </div>
  );
}

/** Lo que dice un documento de Linky, desde su contenido: se lee bien en una pantalla angosta y trae los datos de cada gráfica. */
export function ContentView(props: ViewProps & { doc: DocIR }) {
  const { box, k } = useTextual(props, 840);
  return (
    <div className="v-content" ref={box}>
      <div className="v-content__zoom" style={{ zoom: k }}>
        <DocumentView doc={props.doc} />
      </div>
    </div>
  );
}

/** No se puede mostrar: se dice por qué y se ofrece descargar. */
export function NoView({ att, reason, icon }: { att: { id: string }; reason: string; icon: ReactNode }) {
  return (
    <div className="v-none" role="status">
      {icon}
      <p>{reason}</p>
      <a className="btn btn--primary btn--md" href={api.fileUrl(att.id, true)} download>
        <Icon name="download" size={17} />
        <span>Descargar</span>
      </a>
    </div>
  );
}
