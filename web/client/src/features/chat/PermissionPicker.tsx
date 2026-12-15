/** Modo de permiso de la persona, al lado de donde escribe: cuándo Linky pregunta antes de escribir en Azure, Ripor o Chat. */
import { useRef, useState } from "react";
import type { PermissionMode } from "../../../../shared/protocol";
import { Menu, Tooltip } from "../../ui/floating";
import { Icon } from "../../ui/icons";
import { useConfirm } from "../../ui/primitives";

export const MODE_LABEL: Record<PermissionMode, string> = { normal: "Normal", total: "Acceso total" };
const DETAIL: Record<PermissionMode, string> = {
  normal: "Pide permiso para borrar y para lo que tenga riesgo: horas, entregas, Ripor, mensajes y cambios en lote.",
  total: "Solo pide permiso para borrar. Todo lo demás lo aplica directo y te muestra qué quedó.",
};

export function PermissionPicker({ mode, onChange }: { mode: PermissionMode; onChange: (m: PermissionMode) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const confirm = useConfirm();
  const pick = async (m: PermissionMode) => {
    if (m === mode) return;
    // Pasar a acceso total se confirma; volver a normal, no.
    const ok =
      m === "normal" ||
      (await confirm({
        title: "Acceso total",
        message: "Linky escribirá en Azure, Ripor y Google Chat sin preguntarte. Solo te pedirá permiso para borrar. Cada cambio queda a la vista en el chat y puedes volver a Normal cuando quieras.",
        confirmLabel: "Usar acceso total",
      }));
    if (ok) onChange(m);
  };
  return (
    <>
      <Tooltip text="Cuándo Linky pide permiso" disabled={open}>
        <button ref={anchor} type="button" className={`mode mode--${mode}`} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={`Permisos: ${MODE_LABEL[mode]}`}>
          <Icon name="shield" size={15} />
          <span className="mode__label">{MODE_LABEL[mode]}</span>
          <Icon name="chevronDown" size={13} />
        </button>
      </Tooltip>
      <Menu
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        side="top"
        align="end"
        header={<span className="menu__title">Cuándo pide permiso</span>}
        items={(["normal", "total"] as const).map((m) => ({ id: m, label: MODE_LABEL[m], detail: DETAIL[m], checked: m === mode, onSelect: () => void pick(m) }))}
      />
    </>
  );
}
