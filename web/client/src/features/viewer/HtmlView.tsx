/**
 * Un HTML como página o como código. La página es de otra persona: se ve en un marco aislado (server/files/pageRoutes.ts) y encima
 * siempre queda dicho que es un archivo, también en pantalla completa, para que nada de adentro pase por Linky.
 */
import { useEffect, useRef, useState } from "react";
import type { PageInfo } from "../../../../shared/fileView";
import { ApiError, api } from "../../api";
import { MSG } from "../../../../shared/messages";
import { Icon } from "../../ui/icons";
import { IconButton } from "../../ui/primitives";
import { TextView } from "./PlainViews";
import type { ViewProps } from "./load";

export function HtmlView(props: ViewProps) {
  const { att, onFail, onReady } = props;
  const [info, setInfo] = useState<PageInfo | null>(null);
  const [mode, setMode] = useState<"page" | "code">("page");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stop = new AbortController();
    void api.filePage(att.id, stop.signal).then(
      (i) => !stop.signal.aborted && setInfo(i),
      (e) => !stop.signal.aborted && onFail(e instanceof ApiError ? e.message : MSG.fileOpen),
    );
    return () => stop.abort();
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!info) return null;
  const said = notesOf(info);
  return (
    <div className="v-web" ref={box}>
      <div className="v-web__bar">
        <p className="v-web__who">
          <Icon name="shield" size={15} />
          <span>
            <strong>Es un archivo, no es Linky.</strong> Se ve aislado y sin internet. No escribas contraseñas.
          </span>
        </p>
        <div className="seg" role="group" aria-label="Cómo se ve el archivo">
          {(["page", "code"] as const).map((m) => (
            <button key={m} type="button" className={mode === m ? "is-on" : ""} aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m === "page" ? (info.deck ? "Láminas" : "Página") : "Código"}
            </button>
          ))}
        </div>
        {mode === "page" && document.fullscreenEnabled && <IconButton icon="fit" label="Pantalla completa" size="sm" onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : box.current?.requestFullscreen())} />}
      </div>
      {mode === "page" && said.length > 0 && (
        <details className="v-web__notes">
          <summary>{said[0]}</summary>
          {said.slice(1).map((t) => (
            <p key={t}>{t}</p>
          ))}
        </details>
      )}
      {mode === "page" ? <iframe className="v-web__frame" title={`Contenido de ${att.name}`} src={api.filePageUrl(att.id)} referrerPolicy="no-referrer" onLoad={onReady} /> : (
        <div className="v-web__code">
          <TextView {...props} />
        </div>
      )}
    </div>
  );
}

/** Lo que no se ve igual que en el navegador, en palabras para la persona. El primero resume. */
function notesOf(i: PageInfo): string[] {
  const out: string[] = [];
  const n = i.missing.length + i.missingMore;
  if (n) out.push(`${n === 1 ? "Le falta un archivo que no viene" : `Le faltan ${n} archivos que no vienen`} adentro: puede verse distinta de como es.`, `Lo que falta: ${i.missing.join(", ")}${i.missingMore ? ` y ${i.missingMore} más` : ""}. Pide la versión en un solo archivo.`);
  if (i.scripts) out.push(`Trae guiones y Linky no los ejecuta por seguridad${i.deck ? ": las láminas las pasa Linky" : ""}. Lo que dependa de ellos (gráficas, menús, animaciones) no aparece; si confías en quien te lo envió, descárgalo y ábrelo en tu navegador.`);
  if (i.links) out.push(`Sus enlaces no se abren desde aquí (${i.links}).`);
  if (i.forms) out.push("Sus formularios están desactivados.");
  return out;
}
