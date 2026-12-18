/** Puente de Google (admin): los pasos para publicarlo una sola vez, con el código listo para copiar, y la dirección que deja. */
import { useCallback, useEffect, useState } from "react";
import type { BridgeSetup } from "../../../../shared/puente";
import { SheetSchemas } from "../../../../shared/puente";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, Input, Spinner, useConfirm, useToast } from "../../ui/primitives";

function Copy({ file }: { file: BridgeSetup["archivos"][number] }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  return (
    <Button
      size="sm"
      icon={done ? "check" : "copy"}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(file.contenido);
          setDone(true);
          setTimeout(() => setDone(false), 2_000);
        } catch {
          toast("error", "El navegador no dejó copiar. Intenta de nuevo.");
        }
      }}
    >
      {done ? "Copiado" : `Copiar ${file.nombre}`}
    </Button>
  );
}

export function BridgePanel({ active }: { active: boolean }) {
  const [s, setS] = useState<BridgeSetup | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();
  const load = useCallback(async () => {
    try {
      const r = await api.bridgeSetup();
      setS(r);
      setUrl(r.url ?? "");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    if (active) void load();
  }, [active, load]);
  if (!s) return error ? <p className="field__error">{error}</p> : <Spinner />;
  const file = (nombre: string) => s.archivos.find((a) => a.nombre === nombre)!;
  return (
    <section className="platform__card bridge">
      <h3>Puente de Google</h3>
      <p>{s.url ? `Publicado. ${s.conectadas} de ${s.personas} personas conectadas.` : "Lleva a Linky el calendario, los correos del día y las hojas de cálculo de cada persona, sin abrir navegadores en el servidor. Se publica una sola vez."}</p>
      <p>{s.modo === "directo" ? "Google le entrega los datos a Linky cada pocos minutos, aunque nadie la tenga abierta." : "Google no llega a esta dirección de Linky desde internet y no hace falta: los datos de cada persona se actualizan mientras tiene Linky abierta en su navegador."}</p>
      {s.cambio && (
        <div className="notice notice--warn">
          <Icon name="alert" size={16} />
          <span>La dirección de Linky cambió a {s.origen}. Copia otra vez los dos archivos en el mismo proyecto y publica una versión nueva; después guarda aquí la misma dirección.</span>
        </div>
      )}
      <details className="steps" open={!s.url || s.cambio}>
        <summary>Cómo se publica</summary>
        <ol>
          <li>
            Entra a{" "}
            <a href="https://script.google.com/home/projects/create" target="_blank" rel="noreferrer noopener">
              script.google.com
            </a>{" "}
            con tu cuenta de la empresa y ponle de nombre «Puente de Linky».
          </li>
          <li>
            Borra lo que trae el archivo <em>Código.gs</em> y pega este. <Copy file={file("Puente.gs")} />
          </li>
          <li>
            En <em>Configuración del proyecto</em> marca «Mostrar el archivo de manifiesto appsscript.json», vuelve al editor, ábrelo y pega este. <Copy file={file("appsscript.json")} />
          </li>
          {s.modo === "directo" && (
            <li>
              En <em>Compartir</em>, deja el acceso general en tu empresa como <strong>Lector</strong>: Google lo exige para que el puente corra por cada persona.
            </li>
          )}
          <li>
            Guarda. En <em>Implementar › Nueva implementación › Aplicación web</em> deja lo que ya viene: ejecutar como <strong>el usuario que accede a la aplicación web</strong> y acceso para <strong>todos en tu empresa</strong>. Copia la dirección que termina en <code>/exec</code> y pégala aquí.
          </li>
        </ol>
      </details>
      <form
        className="form-grid form-grid--go"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          const p = SheetSchemas.bridgeUrl.safeParse({ url: url.trim() });
          if (!p.success) return setError(p.error.issues[0].message);
          setBusy(true);
          setError(null);
          try {
            await api.saveBridge(p.data.url);
            toast("ok", p.data.url ? "Puente publicado: cada persona ya puede conectar su Google." : "Puente quitado.");
            await load();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Dirección de la aplicación web" error={error}>
          {(id) => (
            <Input
              id={id}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setError(null);
              }}
              placeholder="https://script.google.com/a/macros/…/exec"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!error}
            />
          )}
        </Field>
        <div className="form-go">
          <Button type="submit" variant="primary" loading={busy} disabled={url.trim() === (s.url ?? "") && !s.cambio}>
            Guardar
          </Button>
          {s.url && (
            <Button
              type="button"
              variant="ghost"
              icon="trash"
              disabled={busy}
              onClick={async () => {
                if (!(await confirm({ title: "Quitar el puente de Google", message: "Las personas dejan de recibir su calendario, correos y hojas por el puente hasta que publiques otro. Su cuenta de Google no se toca.", confirmLabel: "Quitar", tone: "danger" }))) return;
                setBusy(true);
                try {
                  await api.saveBridge("");
                  toast("ok", "Puente quitado.");
                  await load();
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Quitar puente
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}
