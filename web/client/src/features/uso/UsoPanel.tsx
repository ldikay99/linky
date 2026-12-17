/** Lo que cada persona sabe de su uso del asistente: para qué es, cuánto lleva hoy y qué queda registrado. */
import { useEffect, useState } from "react";
import type { UsoPropio } from "../../../../shared/uso";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { IconButton, Overlay, Spinner, useToast } from "../../ui/primitives";

const num = (n: number) => n.toLocaleString("es-CO");

export function UsoPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [uso, setUso] = useState<UsoPropio | null>(null);
  const toast = useToast();
  useEffect(() => {
    if (open) void api.miUso().then(setUso, (e: Error) => toast("error", e.message));
  }, [open, toast]);
  return (
    <Overlay open={open} onClose={onClose} kind="sheet" label="Uso del asistente">
      <div className="sheet">
        <header className="sheet__head">
          <div>
            <h2>Uso del asistente</h2>
            <p className="sheet__sub">
              <Icon name="shield" size={13} /> Linky es para temas de trabajo.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <div className="sheet__body uso">
          <section className="platform__card">
            <h3>Hoy</h3>
            {uso === null ? (
              <Spinner size={16} />
            ) : uso.tope ? (
              <>
                <progress className="uso__bar" max={uso.tope} value={Math.min(uso.hoy, uso.tope)} aria-label="Consumo de hoy" />
                <p className="small">
                  {num(uso.hoy)} de {num(uso.tope)} tokens. Se renueva cada día.
                </p>
              </>
            ) : (
              <p className="small">{num(uso.hoy)} tokens. No tienes tope.</p>
            )}
          </section>
          <section className="platform__card">
            <h3>Para qué sirve</h3>
            <p className="small">Cualquier cosa de tu trabajo: registrar el día, textos, documentos, análisis, código o aprender algo que necesites. Lo personal y lo que pueda hacer daño no se atiende.</p>
          </section>
          <section className="platform__card">
            <h3>Qué queda registrado</h3>
            <p className="small">
              Si Linky frena algo, guarda tu nombre, la fecha, el motivo (por ejemplo «ajeno al trabajo») y dónde pasó. Lo ven los admins. No se guarda lo que escribiste, y tus conversaciones siguen siendo solo tuyas.
            </p>
            <p className="small">Antes de contestarte, el mismo proveedor de IA revisa en una llamada corta de qué trata tu mensaje. También revisa lo que el asistente va a escribir en Azure, Ripor, hojas, documentos y mensajes.</p>
          </section>
        </div>
      </div>
    </Overlay>
  );
}
