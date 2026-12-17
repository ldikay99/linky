/** Recorta un video más largo de lo permitido antes de comprimirlo. Se ve desde el equipo de la persona: el original no se sube. */
import { useEffect, useRef, useState } from "react";
import { clockOf } from "../../../../../shared/video";
import { Button, IconButton, Overlay } from "../../../ui/primitives";
import type { Trim } from "./compress.worker";
import "../../../styles/video.css";

/** Con menos de esto no hay nada que ver. */
const LEAST = 1;

export function TrimDialog({ file, seconds, max, onClose, onDone }: { file: File; seconds: number; max: number; onClose: () => void; onDone: (t: Trim) => void }) {
  const [trim, setTrim] = useState<Trim>({ start: 0, end: Math.min(max, seconds) });
  const [url, setUrl] = useState<string | null>(null);
  const [blind, setBlind] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const seek = (t: number) => {
    if (player.current) player.current.currentTime = t;
  };
  /** Al mover un extremo, el otro se corre si el tramo queda más largo de lo permitido o al revés. */
  const start = (t: number) => {
    const s = Math.min(Math.max(0, t), seconds - LEAST);
    setTrim(({ end }) => ({ start: s, end: Math.min(seconds, Math.max(s + LEAST, Math.min(end, s + max))) }));
    seek(s);
  };
  const end = (t: number) => {
    const e = Math.max(Math.min(seconds, t), LEAST);
    setTrim(({ start: s }) => ({ start: Math.max(0, Math.min(e - LEAST, Math.max(s, e - max))), end: e }));
    seek(e);
  };
  const here = () => player.current?.currentTime ?? 0;
  const pct = (t: number) => `${(t / seconds) * 100}%`;

  return (
    <Overlay open onClose={onClose} label="Recortar video">
      <div className="trim">
        <header className="trim__head">
          <div>
            <h2>Recortar video</h2>
            <p className="muted small">
              Dura {clockOf(seconds)} y el máximo es {clockOf(max)}. Elige la parte que sirve de evidencia; el original se queda en tu equipo.
            </p>
          </div>
          <IconButton icon="x" label="Cerrar" onClick={onClose} />
        </header>
        {blind ? (
          <p className="trim__blind">Tu navegador no muestra este formato, pero puedes elegir el tramo con los controles.</p>
        ) : (
          url && (
            <video
              ref={player}
              src={url}
              controls
              playsInline
              preload="metadata"
              aria-label={file.name}
              onError={() => setBlind(true)}
              onTimeUpdate={(e) => {
                // Al reproducir se oye y se ve solo el tramo elegido.
                const v = e.currentTarget;
                if (!v.paused && v.currentTime >= trim.end && v.currentTime < trim.end + 1) v.pause();
              }}
            />
          )
        )}
        <div className="trim__track" aria-hidden="true">
          <span style={{ left: pct(trim.start), width: pct(trim.end - trim.start) }} />
        </div>
        {(
          [
            ["Inicio", trim.start, start, "Empezar aquí"],
            ["Fin", trim.end, end, "Terminar aquí"],
          ] as const
        ).map(([name, value, set, action]) => (
          <div key={name} className="trim__row">
            <label>
              <span>{name}</span>
              <input type="range" min={0} max={seconds} step={0.1} value={value} aria-valuetext={clockOf(value)} onChange={(e) => set(Number(e.target.value))} />
            </label>
            <output>{clockOf(value)}</output>
            {!blind && (
              <Button size="sm" onClick={() => set(here())}>
                {action}
              </Button>
            )}
          </div>
        ))}
        <footer className="trim__foot">
          <span className="muted small" role="status">
            Quedan {clockOf(trim.end - trim.start)}
          </span>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" onClick={() => onDone(trim)}>
            Recortar y comprimir
          </Button>
        </footer>
      </div>
    </Overlay>
  );
}
