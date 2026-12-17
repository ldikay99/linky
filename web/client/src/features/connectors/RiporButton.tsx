/**
 * Conectar Ripor sin copiar nada: un botón de un solo uso para la barra de favoritos que, pulsado en ripor.co, le entrega la
 * sesión a Linky. Esta pantalla espera y se actualiza sola.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { Button, Spinner, useToast } from "../../ui/primitives";

const POLL_MS = 5_000;

export function RiporButton({ onDone }: { onDone?: () => void }) {
  const [made, setMade] = useState<{ href: string; from: number; until: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const link = useRef<HTMLAnchorElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!made) return;
    // React no deja poner una dirección javascript: en href, y aquí es justo lo que se arrastra. En esta página no corre: la
    // política de seguridad de Linky lo impide.
    link.current?.setAttribute("href", made.href);
    // De a una: la siguiente pregunta espera la respuesta de la anterior, así una respuesta lenta no avisa dos veces.
    let t = 0, gone = false;
    const ask = async () => {
      if (Date.now() > made.until) return setMade(null);
      const s = await api.riporButtonUsed(made.from).catch(() => null);
      if (gone) return;
      if (!s?.conectado) return void (t = window.setTimeout(ask, POLL_MS));
      setMade(null);
      toast("ok", "Ripor conectado.");
      done.current?.();
    };
    t = window.setTimeout(ask, POLL_MS);
    return () => {
      gone = true;
      window.clearTimeout(t);
    };
  }, [made, toast]);
  if (!made) {
    return (
      <div className="login-action">
        <Button
          variant="primary"
          icon="plug"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await api.riporButton();
              setMade({ href: r.boton, from: r.desde, until: Date.now() + r.minutos * 60_000 });
            } catch (e) {
              toast("error", (e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          Conectar Ripor
        </Button>
      </div>
    );
  }
  return (
    <div className="steps">
      <ol>
        <li>
          Arrastra este botón a la barra de favoritos (si no la ves: <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd>).
          <a
            ref={link}
            className="btn btn--secondary btn--md steps__drag"
            draggable
            onClick={(e) => {
              e.preventDefault();
              toast("info", "No lo pulses aquí: arrástralo a la barra de favoritos y púlsalo en ripor.co.");
            }}
          >
            Conectar con Linky
          </a>
        </li>
        <li>
          Abre{" "}
          <a href="https://ripor.co/u/horas" target="_blank" rel="noreferrer noopener">
            ripor.co
          </a>{" "}
          con tu sesión iniciada y pulsa ahí el botón.
        </li>
        <li>Para seguir usando Ripor en tu navegador, vuelve a iniciar sesión: la que tenías pasó a Linky, y así ninguna cierra la otra.</li>
      </ol>
      <p className="login-action__hint" role="status">
        <Spinner size={13} />
        <span>Esperando. El botón sirve una vez y por 10 minutos; después bórralo de tus favoritos.</span>
      </p>
    </div>
  );
}
