/**
 * El lienzo del flujo (se carga solo al abrir el editor): nodos pequeños (ícono del grupo con su color, nombre y una línea
 * de resumen) que se arrastran, aristas que se conectan desde los puntos de cada nodo, zoom, desplazamiento y «Ordenar». Un
 * Si tiene dos salidas, Sí y No. Cada nodo es un botón que se alcanza con Tab; Supr lo quita. Lo que haría (o hizo) cada
 * nodo se pinta en su borde: verde, rojo o ámbar (espera permiso). En Corridas es de solo lectura.
 */
import "@xyflow/react/dist/style.css";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Background, Handle, MarkerType, Panel, Position, ReactFlow, ReactFlowProvider, useNodesInitialized, useReactFlow, type Edge, type Node, type NodeChangeset, type NodeProps } from "@xyflow/react";
import { Icon } from "../../ui/icons";
import { DRAG_TYPE, RESULT_LABEL, type CanvasEdge, type CanvasNode } from "./canvasTypes";

type Data = CanvasNode & { selected: boolean; readOnly: boolean; onPick: (id: string) => void; onAdd: (id: string, salida?: "si" | "no") => void };

/** Lo más que se achican los nodos al encuadrar solo (con «Ver todo» o el zoom, más). */
const MIN_READABLE = 0.75;
/** «Ver todo» siempre cabe: hasta el flujo más ancho (12 pasos y 4 Si en fila) en un lienzo angosto. */
const MIN_ZOOM = 0.15;
/** Margen de «Ver todo», en píxeles (un número suelto son píxeles en @xyflow). */
const FIT_PADDING = 32;

const RESULT_ICON = { hecha: "check", fallida: "x", descartada: "x", espera: "shield", nada: "info", omitida: "info" } as const;

const FlowNodeCard = memo(function FlowNodeCard({ data }: NodeProps<Node<Data>>) {
  const d = data;
  const what = d.kind === "inicio" ? "Disparador" : d.kind === "si" ? "Condición" : `Paso ${d.order ?? ""}`.trim();
  const label = `${what}: ${d.group} · ${d.title}. ${d.summary}${d.ai ? " Usa IA." : ""}${d.error ? ` Falta: ${d.error}` : ""}${d.result ? ` ${RESULT_LABEL[d.result.estado]}.` : ""}`;
  const tip = [`${d.group} · ${d.title}`, d.summary, d.result ? `${RESULT_LABEL[d.result.estado]}${d.result.lineas[0] ? `: ${d.result.lineas[0]}` : ""}` : "", d.error ? `Falta: ${d.error}` : ""].filter(Boolean).join("\n");
  return (
    <div className={`fnode is-${d.kind} tone-${d.tone} ${d.selected ? "is-selected" : ""} ${d.error ? "has-error" : ""} ${d.result ? `run-${d.result.estado}` : ""}`}>
      {d.kind !== "inicio" && <Handle type="target" position={Position.Left} className="fnode__in" aria-label="Entrada" isConnectable={!d.readOnly} />}
      <button type="button" className="fnode__main" aria-label={label} aria-pressed={d.selected} title={tip} onClick={() => d.onPick(d.id)}>
        <span className="fnode__icon" aria-hidden="true">
          <Icon name={d.icon} size={15} />
        </span>
        <span className="fnode__text">
          <strong className="fnode__title">
            {d.kind === "paso" && d.order ? <span className="fnode__order">{d.order}</span> : null}
            <span className="fnode__name">{d.title}</span>
            {d.ai ? <span className="ai-badge">IA</span> : null}
          </strong>
          <span className="fnode__summary">{d.summary}</span>
        </span>
        {d.result ? (
          <span className={`fnode__result is-${d.result.estado}`} aria-hidden="true">
            <Icon name={RESULT_ICON[d.result.estado]} size={10} strokeWidth={2.4} />
          </span>
        ) : d.error ? (
          <span className="fnode__error" aria-hidden="true">
            <Icon name="alert" size={12} />
          </span>
        ) : null}
      </button>
      {d.kind === "si" ? (
        <>
          <Handle type="source" id="si" position={Position.Right} className="fnode__out is-si" style={{ top: "30%" }} aria-label="Salida Sí" isConnectable={!d.readOnly} />
          <Handle type="source" id="no" position={Position.Right} className="fnode__out is-no" style={{ top: "72%" }} aria-label="Salida No" isConnectable={!d.readOnly} />
          <span className="fnode__exit is-si" aria-hidden="true">
            Sí
          </span>
          <span className="fnode__exit is-no" aria-hidden="true">
            No
          </span>
          {!d.readOnly && (
            <span className="fnode__adds">
              <button type="button" className="fnode__add is-si" aria-label={`Agregar por Sí después de ${d.title}`} title="Agregar por Sí" onClick={() => d.onAdd(d.id, "si")}>
                <Icon name="plus" size={11} />
              </button>
              <button type="button" className="fnode__add is-no" aria-label={`Agregar por No después de ${d.title}`} title="Agregar por No" onClick={() => d.onAdd(d.id, "no")}>
                <Icon name="plus" size={11} />
              </button>
            </span>
          )}
        </>
      ) : (
        <>
          <Handle type="source" position={Position.Right} className="fnode__out" aria-label="Salida" isConnectable={!d.readOnly} />
          {!d.readOnly && (
            <span className="fnode__adds">
              <button type="button" className="fnode__add" aria-label={`Agregar después de ${d.title}`} title="Agregar después" onClick={() => d.onAdd(d.id)}>
                <Icon name="plus" size={11} />
              </button>
            </span>
          )}
        </>
      )}
    </div>
  );
});
const NODE_TYPES = { flujo: FlowNodeCard };

type Props = {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  selected: string | null;
  /** Cambia cuando el flujo cambia de forma: se vuelve a encuadrar todo. */
  fitKey: string;
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, y: number) => void;
  onConnect: (de: string, a: string, salida?: "si" | "no") => string | null;
  /** Quita la conexión de `de` (por `salida`) hacia `a`. */
  onDisconnect: (a: string, de: string, salida?: "si" | "no") => void;
  onRemove: (id: string) => void;
  onAdd: (id: string, salida?: "si" | "no") => void;
  onDrop: (kind: string, x: number, y: number) => void;
  onLayout: () => void;
  /** Ver el mismo flujo como lista. */
  onList: () => void;
  /** Solo mirar (Corridas): ni mover, ni conectar, ni quitar. */
  readOnly?: boolean;
  onProblem: (text: string) => void;
};

function Canvas(p: Props) {
  const flow = useReactFlow();
  const build = useCallback(
    (): Array<Node<Data>> =>
      p.nodes.map((n) => ({
        id: n.id,
        type: "flujo",
        position: { x: n.x, y: n.y },
        data: { ...n, selected: n.id === p.selected, readOnly: Boolean(p.readOnly), onPick: p.onSelect, onAdd: p.onAdd },
        selected: n.id === p.selected,
        deletable: n.kind !== "inicio" && !p.readOnly,
        draggable: !p.readOnly,
        ariaLabel: `${n.kind === "inicio" ? "Disparador" : n.kind === "si" ? "Condición" : "Paso"}: ${n.title}`,
      })),
    [p.nodes, p.selected, p.readOnly, p.onSelect, p.onAdd],
  );
  const [nodes, setNodes] = useState<Array<Node<Data>>>(build);
  // Lo medido se conserva: sin eso, cada cambio del borrador (hasta escribir el nombre) los ocultaría hasta volver a medirlos.
  useEffect(
    () =>
      setNodes((prev) => {
        const had = new Map(prev.map((n) => [n.id, n.measured]));
        return build().map((n) => (had.get(n.id) ? { ...n, measured: had.get(n.id) } : n));
      }),
    [build],
  );
  const edges = useMemo<Edge[]>(
    () =>
      p.edges.map((e) => ({
        id: `${e.de}>${e.a}${e.salida ? `:${e.salida}` : ""}`,
        source: e.de,
        target: e.a,
        // Por cuál salida va lo dice el Si (Sí en verde, No en rojo y punteado); la arista no repite la etiqueta.
        ...(e.salida ? { sourceHandle: e.salida } : {}),
        type: "smoothstep",
        className: `fedge ${e.salida ? `is-${e.salida}` : ""} ${e.result ? `run-${e.result}` : ""}`,
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
        deletable: !p.readOnly,
        ariaLabel: `Conexión hacia ${p.nodes.find((n) => n.id === e.a)?.title ?? "un nodo"}${e.salida ? ` por ${e.salida === "si" ? "Sí" : "No"}` : ""}`,
      })),
    [p.edges, p.nodes, p.readOnly],
  );
  // Encuadre: todo el flujo a la vista sin achicar los nodos de más (entre 75 % y 100 %). Si no cabe, se ve desde el disparador
  // y, si el nodo elegido quedaría fuera, se corre lo justo para verlo: así queda a la vista él y lo más posible del flujo.
  const box = useRef<HTMLDivElement>(null);
  const chosen = useRef(p.selected);
  chosen.current = p.selected;
  const frame = useCallback(
    (id: string | null, duration = 150) => {
      const el = box.current;
      const all = flow.getNodes();
      if (!el || !all.length) return;
      const W = el.clientWidth;
      const H = el.clientHeight;
      const m = 40;
      const b = flow.getNodesBounds(all);
      const zoom = Math.min(1, Math.max(MIN_READABLE, Math.min((W - 2 * m) / Math.max(b.width, 1), (H - 2 * m) / Math.max(b.height, 1))));
      // Cada eje: centrado si cabe; si no, desde el comienzo del flujo (el disparador, arriba a la izquierda).
      const axis = (start: number, size: number, room: number) => (size * zoom <= room - 2 * m ? (room - size * zoom) / 2 - start * zoom : m - start * zoom);
      let x = axis(b.x, b.width, W);
      let y = axis(b.y, b.height, H);
      const n = id ? flow.getNode(id) : undefined;
      if (n) {
        const nx = n.position.x * zoom + x;
        const ny = n.position.y * zoom + y;
        const nw = (n.measured?.width ?? 180) * zoom;
        const nh = (n.measured?.height ?? 56) * zoom;
        if (nx + nw > W - m) x -= nx + nw - (W - m);
        if (nx < m) x += m - nx;
        if (ny + nh > H - m) y -= ny + nh - (H - m);
        if (ny < m) y += m - ny;
      }
      void flow.setViewport({ x, y, zoom }, { duration });
    },
    [flow],
  );
  /** Solo lo justo para que el nodo elegido se vea, sin cambiar el zoom (al elegir otro nodo). */
  const showNode = useCallback(
    (id: string | null, duration = 150) => {
      const el = box.current;
      const n = id ? flow.getNode(id) : undefined;
      if (!el || !n) return;
      const { x, y, zoom } = flow.getViewport();
      const w = (n.measured?.width ?? 180) * zoom;
      const h = (n.measured?.height ?? 56) * zoom;
      const sx = n.position.x * zoom + x;
      const sy = n.position.y * zoom + y;
      const m = 40;
      const dx = sx < m ? m - sx : sx + w > el.clientWidth - m ? el.clientWidth - m - (sx + w) : 0;
      const dy = sy < m ? m - sy : sy + h > el.clientHeight - m ? el.clientHeight - m - (sy + h) : 0;
      if (dx || dy) void flow.setViewport({ x: x + dx, y: y + dy, zoom }, { duration });
    },
    [flow],
  );
  const fit = useCallback((duration: number) => frame(chosen.current, duration), [frame]);
  const fitted = useRef("");
  // Con los nodos ya medidos (su tamaño cuenta para encuadrar).
  const measured = useNodesInitialized();
  useEffect(() => {
    if (!measured || fitted.current === p.fitKey) return;
    const first = !fitted.current;
    fitted.current = p.fitKey;
    // Al abrir y al cambiar la forma del flujo, vuelve a encuadrarse.
    requestAnimationFrame(() => fit(first ? 0 : 200));
  }, [p.fitKey, fit, measured]);
  useEffect(() => {
    requestAnimationFrame(() => showNode(p.selected));
  }, [p.selected, showNode]);

  // Si el espacio del lienzo cambia (se abren o cierran los ajustes, otra ventana), se vuelve a encuadrar con el elegido a la vista.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const seen = { w: 0, h: 0 };
    const ro = new ResizeObserver(([e]) => {
      const { width: w, height: h } = e.contentRect;
      if (Math.abs(w - seen.w) < 8 && Math.abs(h - seen.h) < 8) return;
      const first = !seen.w;
      Object.assign(seen, { w, h });
      if (first) return;
      clearTimeout(t);
      t = setTimeout(() => fit(150), 80);
    });
    ro.observe(el);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [fit]);

  const drop = (e: DragEvent) => {
    const kind = e.dataTransfer.getData(DRAG_TYPE);
    if (!kind) return;
    e.preventDefault();
    const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    p.onDrop(kind, at.x - 90, at.y - 28);
  };
  return (
    <div ref={box} className="flow-canvas" onDragOver={(e) => e.dataTransfer.types.includes(DRAG_TYPE) && (e.preventDefault(), (e.dataTransfer.dropEffect = "copy"))} onDrop={drop}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={(c: NodeChangeset<Node<Data>>) => setNodes((ns) => c.applyTo(ns))}
        onNodeDragStop={(_, node) => p.onMove(node.id, node.position.x, node.position.y)}
        onConnect={(c) => {
          const why = p.onConnect(c.source, c.target, (c.sourceHandle as "si" | "no" | null) ?? undefined);
          if (why) p.onProblem(why);
        }}
        isValidConnection={(c) => !p.readOnly && c.target !== "inicio" && c.source !== c.target}
        nodesConnectable={!p.readOnly}
        onNodesDelete={(ns) => ns.forEach((n) => n.id !== "inicio" && p.onRemove(n.id))}
        onEdgesDelete={(es) => es.forEach((e) => p.onDisconnect(e.target, e.source, (e.sourceHandle as "si" | "no" | null) ?? undefined))}
        onPaneClick={() => p.onSelect(null)}
        deleteKeyCode={p.readOnly ? null : ["Delete", "Backspace"]}
        nodesFocusable
        edgesFocusable
        minZoom={MIN_ZOOM}
        maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{ type: "smoothstep" }}
      >
        <Background gap={20} size={1} className="flow-canvas__dots" />
        <Panel position="bottom-left" className="flow-canvas__tools">
          <button type="button" onClick={() => void flow.zoomIn({ duration: 150 })} aria-label="Acercar" title="Acercar">
            <Icon name="zoomIn" size={15} />
          </button>
          <button type="button" onClick={() => void flow.zoomOut({ duration: 150 })} aria-label="Alejar" title="Alejar">
            <Icon name="zoomOut" size={15} />
          </button>
          <button type="button" onClick={() => void flow.fitView({ padding: FIT_PADDING, minZoom: MIN_ZOOM, maxZoom: 1, duration: 200 })} aria-label="Ver todo el flujo" title="Ver todo">
            <Icon name="fit" size={15} />
          </button>
          {!p.readOnly && (
            <button type="button" onClick={p.onLayout} aria-label="Ordenar el lienzo" title="Ordenar">
              <Icon name="columns" size={14} /> Ordenar
            </button>
          )}
          <button type="button" onClick={p.onList} aria-label="Ver como lista" title="Ver como lista">
            <Icon name="rows" size={14} />
          </button>
        </Panel>
      </ReactFlow>
    </div>
  );
}

export default function FlowCanvas(p: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...p} />
    </ReactFlowProvider>
  );
}
