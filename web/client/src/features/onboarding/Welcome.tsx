import { Logotype, Mascot } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button } from "../../ui/primitives";

/** Primera pantalla de una cuenta nueva. */
export function Welcome({ name, onStart, onSkip }: { name: string; onStart: () => void; onSkip: () => void }) {
  return (
    <div className="welcome">
      <div className="welcome__glow" aria-hidden="true" />
      <div className="welcome__grid" aria-hidden="true" />
      <div className="welcome__content">
        <Mascot size={132} />
        <div className="welcome__word">
          <Logotype size={54} />
        </div>
        <p className="welcome__tag">Tu día de trabajo, reportado por tu IA.</p>
        <p className="welcome__lead">
          {name.trim() ? `Hola, ${name.trim().split(/\s+/)[0]}.` : "Hola."} Linky reúne lo que hiciste en Azure DevOps, tus reuniones y correos, y lo deja registrado en Azure y Ripor. Tú solo revisas y apruebas.
        </p>
        <ul className="welcome__points">
          <li>
            <Icon name="shield" size={16} /> Tú decides cuándo Linky te pide permiso.
          </li>
          <li>
            <Icon name="lock" size={16} /> Credenciales y conversaciones cifradas.
          </li>
          <li>
            <Icon name="mic" size={16} /> Escribe, dicta o adjunta evidencias.
          </li>
        </ul>
        <div className="welcome__actions">
          <Button variant="primary" size="lg" icon="arrowRight" onClick={onStart}>
            Comenzar
          </Button>
          <Button variant="ghost" size="lg" onClick={onSkip}>
            Ya tengo todo listo
          </Button>
        </div>
        <p className="welcome__credit">por Jonathan Contreras</p>
      </div>
    </div>
  );
}
