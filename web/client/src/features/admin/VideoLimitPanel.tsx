/** Cuánto puede durar un video de evidencia en toda la plataforma (solo admin). Rige desde el siguiente video que alguien elija. */
import { useEffect, useState } from "react";
import { VIDEO, clockOf } from "../../../../shared/video";
import { api } from "../../api";
import { Button, useToast } from "../../ui/primitives";
import "../../styles/video.css";

export function VideoLimitPanel({ active }: { active: boolean }) {
  const [saved, setSaved] = useState<number | null>(null);
  const [value, setValue] = useState<number>(VIDEO.seconds.default);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!active) return;
    api.videoLimit().then(
      (r) => (setSaved(r.seconds), setValue(r.seconds)),
      (e: Error) => toast("error", e.message),
    );
  }, [active, toast]);
  const save = async () => {
    setBusy(true);
    try {
      setSaved((await api.saveVideoLimit(value)).seconds);
      toast("ok", `Los videos pueden durar hasta ${clockOf(value)}.`);
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="platform__card">
      <h3>Videos de evidencia</h3>
      <p>Cuánto puede durar cada video. Se comprimen en el equipo de quien los sube, y Linky solo guarda el resultado.</p>
      <div className="video-limit__row">
        <input type="range" aria-label="Duración máxima de un video" min={VIDEO.seconds.min} max={VIDEO.seconds.max} step={10} value={value} aria-valuetext={clockOf(value)} disabled={saved === null} onChange={(e) => setValue(Number(e.target.value))} />
        <output>{clockOf(value)}</output>
        <Button size="sm" variant="primary" loading={busy} disabled={saved === null || saved === value} onClick={() => void save()}>
          Guardar
        </Button>
      </div>
    </section>
  );
}
