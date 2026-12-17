/** Recuadro para dibujar la firma con el ratón, el dedo o un lápiz. Entra al mensaje como cualquier adjunto, sobre papel blanco para que se vea en el chat;
 * al ponerla en un documento queda solo el trazo. */
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Button, IconButton, Overlay } from "../../ui/primitives";
import "../../styles/figures.css";

type Point = { x: number; y: number; p: number };
const INKS = [
  { name: "Negra", color: "#1b2430" },
  { name: "Azul", color: "#1f3f8f" },
];
/** Medida del dibujo, aparte del tamaño en pantalla: en un celular sale igual de nítida. */
const SIZE = { w: 1200, h: 480 };

export function SignaturePad({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (file: File) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Point[][]>([]);
  const drawing = useRef<number | null>(null);
  const [count, setCount] = useState(0);
  const [ink, setInk] = useState(0);

  const paint = useCallback(() => {
    const c = canvas.current?.getContext("2d");
    if (!c) return;
    c.clearRect(0, 0, SIZE.w, SIZE.h);
    c.strokeStyle = c.fillStyle = INKS[ink].color;
    c.lineCap = c.lineJoin = "round";
    for (const s of strokes.current) {
      if (s.length === 1) {
        c.beginPath();
        c.arc(s[0].x, s[0].y, 4, 0, Math.PI * 2);
        c.fill();
        continue;
      }
      // Cada tramo pasa por los puntos medios: la línea queda curva, sin esquinas.
      for (let i = 1; i < s.length; i++) {
        const [a, b] = [s[i - 1], s[i]];
        const from = i > 1 ? { x: (s[i - 2].x + a.x) / 2, y: (s[i - 2].y + a.y) / 2 } : a;
        const to = i < s.length - 1 ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : b;
        c.lineWidth = 4 + 5 * b.p;
        c.beginPath();
        c.moveTo(from.x, from.y);
        c.quadraticCurveTo(a.x, a.y, to.x, to.y);
        c.stroke();
      }
    }
  }, [ink]);

  useEffect(() => {
    if (open) return;
    strokes.current = [];
    drawing.current = null;
    setCount(0);
  }, [open]);
  useEffect(() => {
    if (open) paint();
  }, [open, paint, count]);

  const point = (e: PointerEvent<HTMLCanvasElement>): Point => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * SIZE.w, y: ((e.clientY - r.top) / r.height) * SIZE.h, p: e.pointerType === "pen" && e.pressure ? e.pressure : 0.4 };
  };
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || drawing.current !== null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = e.pointerId;
    strokes.current.push([point(e)]);
    paint();
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (drawing.current !== e.pointerId) return;
    strokes.current.at(-1)?.push(point(e));
    paint();
  };
  const up = (e: PointerEvent<HTMLCanvasElement>) => {
    if (drawing.current !== e.pointerId) return;
    drawing.current = null;
    setCount(strokes.current.length);
  };
  const undo = () => {
    strokes.current.pop();
    setCount(strokes.current.length);
  };
  const clear = () => {
    strokes.current = [];
    setCount(0);
  };
  const use = () => {
    const c = canvas.current?.getContext("2d");
    if (!c) return;
    c.globalCompositeOperation = "destination-over";
    c.fillStyle = "#fff";
    c.fillRect(0, 0, SIZE.w, SIZE.h);
    c.globalCompositeOperation = "source-over";
    c.canvas.toBlob((b) => {
      if (!b) return;
      onDone(new File([b], "mi-firma.png", { type: "image/png" }));
      onClose();
    }, "image/png");
  };

  return (
    <Overlay open={open} onClose={onClose} kind="modal" label="Dibujar mi firma">
      <div className="dialog sign">
        <header className="dialog__head">
          <h2>Dibujar mi firma</h2>
          <IconButton icon="x" label="Cerrar" type="button" onClick={onClose} />
        </header>
        <div className="sign__paper">
          <canvas ref={canvas} width={SIZE.w} height={SIZE.h} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} role="img" aria-label={count ? "Tu firma" : "Recuadro vacío para firmar"} />
          {!count && <span className="sign__line" aria-hidden="true" />}
        </div>
        <div className="sign__tools">
          <div className="sign__inks" role="group" aria-label="Tinta">
            {INKS.map((x, i) => (
              <button key={x.name} type="button" className="sign__ink" aria-pressed={ink === i} onClick={() => setInk(i)}>
                <span style={{ background: x.color }} aria-hidden="true" />
                {x.name}
              </button>
            ))}
          </div>
          <Button variant="ghost" size="sm" type="button" onClick={undo} disabled={!count}>
            Deshacer
          </Button>
          <Button variant="ghost" size="sm" type="button" onClick={clear} disabled={!count}>
            Limpiar
          </Button>
        </div>
        <p className="sign__note">En el documento va sin fondo. Es la imagen de tu firma, no una firma digital certificada.</p>
        <div className="dialog__actions">
          <Button variant="ghost" type="button" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" type="button" onClick={use} disabled={!count}>
            Adjuntar
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
