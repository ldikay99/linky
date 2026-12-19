/** Lo que hizo una corrida, en palabras: sus líneas, los mensajes que preparó y el chat donde siguió. */
import type { AutomationRun } from "../../../../shared/work";
import { TextWithItems } from "../messages/ItemPeek";
import { ReviewMessage } from "../reports/ReviewPanel";

export function RunDetail({ run, onOpenChat }: { run: AutomationRun; onOpenChat: (id: string) => void }) {
  return (
    <>
      {run.persona && <p className="muted small">Solicitud de {run.persona}</p>}
      {run.detalle.length > 0 && (
        <ul className="auto-detail">
          {run.detalle.map((d, i) => (
            <li key={i}>
              <TextWithItems text={d} />
            </li>
          ))}
        </ul>
      )}
      {!!run.mensajes?.length && (
        <details className="review-run">
          <summary>Ver los {run.mensajes.length} mensajes</summary>
          {run.mensajes.map((m, i) => (
            <ReviewMessage key={i} para={m.para} texto={m.texto} />
          ))}
        </details>
      )}
      {run.conversacion && (
        <button type="button" className="reminder__more" onClick={() => onOpenChat(run.conversacion!)}>
          Abrir el chat
        </button>
      )}
    </>
  );
}
