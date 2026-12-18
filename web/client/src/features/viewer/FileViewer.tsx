/**
 * El visor: cualquier archivo de la conversación, como se ve en su programa. Arriba, el nombre, las versiones y Descargar; abajo,
 * la página, el zoom y la búsqueda. Cada tipo tiene su vista y todas hablan con la misma barra (load.ts).
 *
 * Teclado: ← y → cambian de archivo, + y − acercan y alejan, 0 vuelve al tamaño inicial, Ctrl+F busca, Esc cierra.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { DocIR } from "../../../../shared/documents";
import type { Attachment, FileVersion } from "../../../../shared/protocol";
import { ApiError, api } from "../../api";
import { MSG } from "../../../../shared/messages";
import { Icon, kindIcon } from "../../ui/icons";
import { IconButton, Overlay, formatBytes } from "../../ui/primitives";
import { Dropdown } from "../../ui/select";
import { GridView } from "./GridView";
import { HtmlView } from "./HtmlView";
import { PaperView } from "./PaperView";
import { PdfView } from "./PdfView";
import { ContentView, ImageView, MailView, MediaView, NoView, TextView } from "./PlainViews";
import "../../styles/viewer.css";
import { stepZoom, type Pages, type ViewHandle, type ViewProps, type Zoom } from "./load";

type Kind = "image" | "pdf" | "paper" | "grid" | "mail" | "text" | "media" | "apple" | "web";
const ext = (n: string) => /\.([a-z0-9]{1,8})$/i.exec(n)?.[1].toLowerCase() ?? "";

function kindOf(a: Attachment): Kind {
  if (a.kind === "image") return "image";
  if (a.kind === "pdf") return "pdf";
  if (a.kind === "audio" || a.kind === "video") return "media";
  if (a.kind === "email") return "mail";
  if (a.mediaType.startsWith("application/vnd.apple.")) return "apple";
  if (a.kind === "sheet" || /^text\/(csv|tab-separated-values)$/.test(a.mediaType) || /^(csv|tsv)$/.test(ext(a.name))) return "grid";
  if (a.kind === "html" || /^html?$/.test(ext(a.name))) return "web";
  if (a.kind === "text") return "text";
  return "paper";
}
/** Lo que arma Linky en estos formatos no tiene páginas ni hojas propias: se ve su contenido. */
const CONTENT_ONLY = /^(md|txt|rtf|json|xml|odt|ods|odp)$/;
/** Si el archivo tarda más que esto en mostrar algo, se ve su contenido mientras tanto. */
const PATIENCE_MS = 2500;

export function FileViewer({ items, index, onClose, onIndex }: { items: Attachment[]; index: number; onClose: () => void; onIndex: (i: number) => void }) {
  const current = items[index];
  // Al cerrar se conserva el último archivo mientras dura la animación de salida (sin parpadeo de panel vacío).
  const last = useRef<{ att: Attachment; count: number } | null>(null);
  if (current) last.current = { att: current, count: items.length };
  const att = current ?? last.current?.att;
  const go = useCallback((d: number) => items.length > 1 && onIndex((index + d + items.length) % items.length), [index, items.length, onIndex]);
  return (
    <Overlay open={!!current} onClose={onClose} kind="viewer" label="Visor de archivos">
      {att && <Window key={att.id} att={att} open={!!current} position={items.length > 1 ? `${index + 1} de ${items.length}` : ""} onGo={items.length > 1 ? go : null} onClose={onClose} />}
    </Overlay>
  );
}

function Window({ att: opened, open, position, onGo, onClose }: { att: Attachment; open: boolean; position: string; onGo: ((d: number) => void) | null; onClose: () => void }) {
  const [versions, setVersions] = useState<FileVersion[]>([]);
  const [chosen, setChosen] = useState<Attachment | null>(null);
  const att = chosen ?? opened;
  useEffect(() => {
    let alive = true;
    void api.versions(opened.id).then((r) => alive && setVersions(r.versions), () => undefined);
    return () => {
      alive = false;
    };
  }, [opened.id]);
  return <View key={att.id} {...{ att, versions, open, position, onGo, onClose }} onVersion={(id) => setChosen(versions.find((v) => v.id === id) ?? null)} />;
}

function View({ att, versions, open, position, onGo, onClose, onVersion }: { att: Attachment; versions: FileVersion[]; open: boolean; position: string; onGo: ((d: number) => void) | null; onClose: () => void; onVersion: (id: string) => void }) {
  const kind = kindOf(att);
  const made = versions.length > 0;
  const [doc, setDoc] = useState<DocIR | null>(null);
  /** Ya se sabe si hay contenido que mostrar. */
  const [asked, setAsked] = useState(false);
  /** Lo que la persona eligió ver, o lo que ya estaba usando cuando llegó el archivo. null: lo decide el visor. */
  const [chosen, setChosen] = useState<"file" | "content" | null>(null);
  const [slow, setSlow] = useState(false);
  const [zoom, setZoom] = useState<Zoom>("auto");
  const [scale, setScale] = useState(1);
  const [pages, setPages] = useState<Pages | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const handle = useRef<ViewHandle>({});
  const content = useRef<ViewHandle>({});
  // Sin contenido propio (un .md, un .txt o uno que subió la persona) se ve el archivo, que es ese mismo texto.
  const only = made && CONTENT_ONLY.test(ext(att.name)) && (doc !== null || !asked);
  // Sin elección manda el archivo real; su contenido lo reemplaza si falló o solo mientras tarda.
  const showing = only || (chosen ?? (doc && !ready && (failed || slow) ? "content" : "file")) === "content" ? "content" : "file";
  const live = showing === "content" ? content : handle;

  // Lo que armó Linky también se puede ver desde su contenido; y si el archivo falla o tarda, eso se ve primero.
  useEffect(() => {
    // Un PDF y una página web no tienen otra vista de su contenido: no se le pide nada más al servidor mientras se abren.
    if (!made || kind === "pdf" || kind === "web") return;
    let alive = true;
    void api.preview(att.id).then((p) => alive && p.kind === "document" && setDoc(p.doc), () => undefined).finally(() => alive && setAsked(true));
    return () => {
      alive = false;
    };
  }, [made, att.id, kind]);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), PATIENCE_MS);
    return () => clearTimeout(t);
  }, []);
  // Quien ya está leyendo o buscando en el contenido se queda en él cuando llega el archivo.
  const stay = () => {
    if (showing === "content") setChosen((c) => c ?? "content");
  };

  // ---- buscar
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ n: number; at: number; more: boolean } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const run = useRef(0);
  const search = useCallback(
    async (q: string, keep = false) => {
      const mine = ++run.current;
      if (!q.trim()) {
        live.current.show?.(-1);
        return setFound(null);
      }
      const r = await Promise.resolve(live.current.find?.(q) ?? { n: 0 }).catch(() => ({ n: 0 }) as { n: number; more?: boolean });
      if (mine !== run.current) return;
      setFound((f) => {
        const at = keep && f ? Math.min(f.at, Math.max(0, r.n - 1)) : 0;
        if (!keep || !f?.n) live.current.show?.(r.n ? at : -1);
        return { n: r.n, at, more: Boolean(r.more) };
      });
    },
    [live],
  );
  useEffect(() => {
    if (!finding) return;
    const t = setTimeout(() => void search(query), 180);
    return () => clearTimeout(t);
  }, [query, finding, showing, search]);
  const step = (d: number) => {
    if (!found?.n) return;
    const at = (found.at + d + found.n) % found.n;
    live.current.show?.(at);
    setFound({ ...found, at });
  };
  useEffect(() => {
    if (finding) stay();
  }, [finding]); // eslint-disable-line react-hooks/exhaustive-deps
  const closeFind = useCallback(() => {
    run.current++;
    live.current.show?.(-1);
    setFinding(false);
    setFound(null);
  }, [live]);
  const more = useRef(0);
  const onMore = () => {
    if (!finding || !query.trim()) return;
    clearTimeout(more.current);
    more.current = window.setTimeout(() => void search(query, true), 250);
  };

  const searchable = !failed && kind !== "image" && kind !== "media" && kind !== "apple" && kind !== "web";
  // Una página web trae su propio tamaño, y lo de adentro de su marco no se puede buscar desde aquí (sí con el buscador del navegador).
  const zoomable = !failed && kind !== "media" && kind !== "web";
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // Con otro diálogo encima, el teclado es del de arriba.
      if ([...document.querySelectorAll(".overlay__panel")].pop()?.querySelector(".viewer") == null) return;
      const at = e.target as HTMLElement;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && searchable) {
        e.preventDefault();
        setFinding(true);
        requestAnimationFrame(() => field.current?.select());
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || typing || /^(AUDIO|VIDEO)$/.test(at.tagName) || at.closest(".listbox")) return;
      if (e.key === "ArrowRight") onGo?.(1);
      else if (e.key === "ArrowLeft") onGo?.(-1);
      else if (zoomable && (e.key === "+" || e.key === "=")) setZoom(stepZoom(scale, 1));
      else if (zoomable && e.key === "-") setZoom(stepZoom(scale, -1));
      else if (zoomable && e.key === "0") setZoom("auto");
      else {
        // Las teclas de moverse funcionan aunque el foco esté en un botón.
        const box = live.current.scroller?.();
        const by = { PageDown: 0.9, PageUp: -0.9, ArrowDown: 0.12, ArrowUp: -0.12, " ": at.closest("button,a,summary") ? 0 : 0.9 }[e.key];
        if (!box || box === at || box.contains(at)) return;
        stay();
        if (by) box.scrollBy({ top: by * box.clientHeight });
        else if (e.key === "Home") box.scrollTop = 0;
        else if (e.key === "End") box.scrollTop = box.scrollHeight;
        else return;
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onGo, scale, searchable, zoomable, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const base = { att, zoom, onScale: setScale, onZoom: setZoom, onMore };
  const props: ViewProps = {
    ...base,
    onPages: setPages,
    onNotes: (n) => setNotes((old) => [...new Set([...old, ...n])]),
    onReady: () => setReady(true),
    onFail: setFailed,
    handle,
  };
  const pct = `${Math.round(scale * 100)} %`;
  const wide = kind === "image" ? "Ajustar a la ventana" : "Ajustar al ancho";
  const here = versions.find((v) => v.id === att.id);
  const shownPages = showing === "file" && !failed ? pages : null;

  return (
    <div className="viewer">
      <header className="viewer__head">
        <span className={`att__icon att__icon--${att.kind}`}>
          <Icon name={kindIcon(att.kind)} size={18} />
        </span>
        <div className="viewer__meta">
          <p className="viewer__name" title={att.name}>
            {att.name}
          </p>
          <p className="viewer__sub">{[formatBytes(att.size), position].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="viewer__actions">
          {versions.length > 1 && here && (
            <div className="viewer__versions">
              <Dropdown look="chip" label="Versión" align="end" value={att.id} onChange={onVersion} options={[...versions].reverse().map((v) => ({ value: v.id, label: `Versión ${v.version}`, ...(v.changes[0] ? { detail: v.changes.slice(0, 2).join(" · ") } : {}) }))} />
            </div>
          )}
          {onGo && (
            <>
              <IconButton icon="chevronLeft" label="Archivo anterior" onClick={() => onGo(-1)} />
              <IconButton icon="chevronRight" label="Archivo siguiente" onClick={() => onGo(1)} />
            </>
          )}
          <a className="btn btn--secondary btn--sm viewer__download" href={api.fileUrl(att.id, true)} download aria-label={`Descargar ${att.name}`}>
            <Icon name="download" size={16} />
            <span>Descargar</span>
          </a>
          <IconButton icon="x" label="Cerrar" onClick={onClose} data-autofocus />
        </div>
      </header>

      {finding && (
        <div className="viewer__find" role="search" data-escape="">
          <Icon name="search" size={15} />
          <input
            ref={field}
            type="search"
            value={query}
            placeholder="Buscar en el archivo"
            aria-label="Buscar en el archivo"
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.stopPropagation();
                closeFind();
              }
            }}
          />
          <span className="viewer__count" aria-live="polite">
            {found ? (found.n ? `${found.at + 1} de ${found.n}${found.more ? "+" : ""}` : "Sin resultados") : ""}
          </span>
          <IconButton icon="chevronLeft" label="Resultado anterior" size="sm" disabled={!found?.n} onClick={() => step(-1)} />
          <IconButton icon="chevronRight" label="Resultado siguiente" size="sm" disabled={!found?.n} onClick={() => step(1)} />
          <IconButton icon="x" label="Cerrar la búsqueda" size="sm" onClick={closeFind} />
        </div>
      )}
      {showing === "file" && notes.length > 0 && !failed && <Notes list={notes} />}

      <div className="viewer__body">
        {!only &&
          (failed ? (
            showing === "file" && <NoView att={att} reason={failed} icon={<Icon name={kindIcon(att.kind)} size={40} />} />
          ) : (
            <div className="viewer__layer" hidden={showing !== "file"}>
              {kind === "image" ? <ImageView {...props} /> : kind === "pdf" ? <PdfView {...props} /> : kind === "media" ? <MediaView {...props} /> : kind === "mail" ? <MailView {...props} /> : kind === "text" ? <TextView {...props} /> : kind === "web" ? <HtmlView {...props} /> : kind === "apple" ? <AppleView {...props} /> : kind === "grid" ? <GridView {...props} /> : <PaperView {...props} />}
            </div>
          ))}
        {doc && showing === "content" && (
          <div className="viewer__layer" onPointerDown={stay} onWheel={stay} onTouchStart={stay} onKeyDown={stay}>
            <ContentView {...props} handle={content} doc={doc} />
          </div>
        )}
      </div>

      {(zoomable || doc) && (
        <footer className="viewer__bar" role="toolbar" aria-label="Vista del archivo">
          <div className="viewer__pages">
            {shownPages && shownPages.unit !== "Hoja" && <PageBox p={shownPages} onGo={(n) => handle.current.goTo?.(n)} />}
            {shownPages?.unit === "Hoja" && shownPages.of > 1 && <span>{`Hoja ${shownPages.at} de ${shownPages.of}`}</span>}
          </div>
          {zoomable && (
            <div className="viewer__zoom">
              <IconButton icon="zoomOut" label="Alejar" onClick={() => setZoom(stepZoom(scale, -1))} />
              <button type="button" className="viewer__pct" onClick={() => setZoom(1)} aria-label={`Zoom ${pct}. Ver al 100 %`} title="Ver al 100 %">
                {pct}
              </button>
              <IconButton icon="zoomIn" label="Acercar" onClick={() => setZoom(stepZoom(scale, 1))} />
              <IconButton icon="fit" label={wide} aria-pressed={zoom === "width"} onClick={() => setZoom(kind === "image" || zoom === "width" ? "auto" : "width")} />
              {(kind === "image" || kind === "apple") && <IconButton icon="rotate" label="Rotar" onClick={() => handle.current.rotate?.()} />}
            </div>
          )}
          <div className="viewer__more">
            {doc && !only && (
              <div className="seg" role="group" aria-label="Qué se ve">
                {(["file", "content"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={showing === m ? "is-on" : ""}
                    aria-pressed={showing === m}
                    onClick={() => setChosen(m)}
                  >
                    {m === "file" ? "Archivo" : "Contenido"}
                  </button>
                ))}
              </div>
            )}
            {searchable && <IconButton icon="search" label="Buscar" aria-expanded={finding} onClick={() => (finding ? closeFind() : setFinding(true))} />}
          </div>
        </footer>
      )}
    </div>
  );
}

/** Página actual: se escribe un número y va a ella. */
function PageBox({ p, onGo }: { p: Pages; onGo: (n: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label className="viewer__page">
      <span className="viewer__unit">{p.unit}</span>
      <input
        inputMode="numeric"
        aria-label={`${p.unit} actual, de ${p.of}`}
        value={text ?? String(p.at)}
        size={Math.max(2, String(p.of).length)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value.replace(/\D/g, "").slice(0, 5))}
        onBlur={() => setText(null)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !text) return;
          onGo(Math.min(p.of, Math.max(1, Number(text))));
          setText(null);
        }}
      />
      <span>{`de ${p.of}${p.more ? "…" : ""}`}</span>
    </label>
  );
}

/** Lo que no se ve igual que en su programa, dicho en una línea. */
function Notes({ list }: { list: string[] }) {
  const [closed, setClosed] = useState(0);
  if (closed >= list.length) return null;
  return (
    <div className="viewer__note" role="status">
      <Icon name="info" size={15} />
      <p>{list.slice(closed).join(" ")}</p>
      <IconButton icon="x" label="Ocultar el aviso" size="sm" onClick={() => setClosed(list.length)} />
    </div>
  );
}

/** Pages, Numbers y Keynote: la vista previa que trae el paquete, si la trae. */
function AppleView(props: ViewProps) {
  const [got, setGot] = useState<{ type: string; blob: Blob } | null>(null);
  const { att, onFail, onNotes } = props;
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      const p = await api.viewPart<{ reason?: string }>(att.id, "0", stop.signal);
      try {
        const blob = await api.viewMedia(att.id, "m0", stop.signal);
        if (p.reason) onNotes([p.reason]);
        setGot({ type: blob.type, blob });
      } catch {
        onFail(p.reason ?? MSG.filePreview);
      }
    })().catch((e) => !stop.signal.aborted && onFail(e instanceof ApiError ? e.message : MSG.fileOpen));
    return () => stop.abort();
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!got) return null;
  return got.type === "application/pdf" ? <PdfView {...props} data={async () => new Uint8Array(await got.blob.arrayBuffer())} /> : <ImageView {...props} source={async () => URL.createObjectURL(got.blob)} />;
}
