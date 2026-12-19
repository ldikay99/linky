/**
 * El lienzo del flujo (se carga solo al abrir el editor): nodos que se arrastran, aristas que se conectan desde los puntos de
 * cada nodo, zoom y desplazamiento, minimapa y «Ordenar». Un Si tiene dos salidas, Sí y No. Cada nodo es un botón que se
 * alcanza con Tab; Supr lo quita. Lo que haría (o hizo) cada nodo se marca encima: en verde, en rojo o esperando permiso.
 */
import "@xyflow/react/dist/style.css";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Background, Handle, MarkerType, MiniMap, Panel, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Edge, type Node, type NodeChangeset, type NodeProps } from "@xyflow/react";
import { Icon } from "../../ui/icons";
import { DRAG_TYPE, RESULT_LABEL, type CanvasEdge, type CanvasNode } from "./canvasTypes";

type Data = CanvasNode & { selected: boolean; onPick: (id: string) => void; onAdd: (id: string, salida?: "si" | "no") => void };

const FlowNodeCard = memo(function FlowNodeCard({ data }: NodeProps<Node<Data>>) {
  const d = data;
  const what = d.kind === "inicio" ? "Disparador" : d.kind === "si" ? "Condición" : `Paso ${d.order ?? ""}`.trim();
  const label = `${what}: ${d.group} · ${d.title}. ${d.summary}${d.ai ? " Usa IA." : ""}${d.error ? ` Falta: ${d.error}` : ""}${d.result ? ` ${RESULT_LABEL[d.result.estado]}.` : ""}`;
  return (
    <div className={`fnode is-${d.kind} tone-${d.tone} ${d.selected ? "is-selected" : ""} ${d.error ? "has-error" : ""} ${d.result ? `run-${d.result.estado}` : ""}`}>
      {d.kind !== "inicio" && <Handle type="target" position={Position.Left} className="fnode__in" aria-label="Entrada" />}
      <button type="button" className="fnode__main" aria-label={label} aria-pressed={d.selected} onClick={() => d.onPick(d.id)}>
        <span className="fnode__top">
          <span className="fnode__icon" aria-hidden="true">
            <Icon name={d.icon} size={15} />
          </span>
          <span className="fnode__group">{d.kind === "paso" && d.order ? `${d.order} · ${d.group}` : d.group}</span>
          {d.ai ? (
            <span className="ai-badge" title="Usa IA: sigue sus «Reglas para la IA»">
              IA
            </span>
          ) : null}
        </span>
        <strong className="fnode__title">{d.title}</strong>
        <span className="fnode__summary">{d.summary}</span>
        {d.result && (
          <span className={`fnode__result is-${d.result.estado}`}>
            <Icon name={d.result.estado === "hecha" ? "check" : d.result.estado === "fallida" ? "x" : d.result.estado === "espera" ? "shield" : "info"} size={12} />
            <span>
              {RESULT_LABEL[d.result.estado]}
              {d.result.lineas[0] ? `: ${d.result.lineas[0]}` : ""}
            </span>
          </span>
        )}
        {d.error && (
          <span className="fnode__error">
            <Icon name="alert" size={12} /> {d.error}
          </span>
        )}
      </button>
      {d.kind === "si" ? (
        <>
          <Handle type="source" id="si" position={Position.Right} className="fnode__out is-si" style={{ top: "34%" }} aria-label="Salida Sí" />
          <Handle type="source" id="no" position={Position.Right} className="fnode__out is-no" style={{ top: "74%" }} aria-label="Salida No" />
          <span className="fnode__exit is-si" aria-hidden="true">
            Sí
          </span>
          <span className="fnode__exit is-no" aria-hidden="true">
            No
          </span>
          <span className="fnode__adds">
            <button type="button" className="fnode__add" aria-label={`Agregar por Sí después de ${d.title}`} onClick={() => d.onAdd(d.id, "si")}>
              <Icon name="plus" size={12} /> Sí
            </button>
            <button type="button" className="fnode__add" aria-label={`Agregar por No después de ${d.title}`} onClick={() => d.onAdd(d.id, "no")}>
              <Icon name="plus" size={12} /> No
            </button>
          </span>
        </>
      ) : (
        <>
          <Handle type="source" position={Position.Right} className="fnode__out" aria-label="Salida" />
          <span className="fnode__adds">
            <button type="button" className="fnode__add" aria-label={`Agregar después de ${d.title}`} onClick={() => d.onAdd(d.id)}>
              <Icon name="plus" size={12} />
            </button>
          </span>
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
  onDisconnect: (a: string) => void;
  onRemove: (id: string) => void;
  onAdd: (id: string, salida?: "si" | "no") => void;
  onDrop: (kind: string, x: number, y: number) => void;
  onLayout: () => void;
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
        data: { ...n, selected: n.id === p.selected, onPick: p.onSelect, onAdd: p.onAdd },
        selected: n.id === p.selected,
        deletable: n.kind !== "inicio",
        ariaLabel: `${n.kind === "inicio" ? "Disparador" : n.kind === "si" ? "Condición" : "Paso"}: ${n.title}`,
      })),
    [p.nodes, p.selected, p.onSelect, p.onAdd],
  );
  const [nodes, setNodes] = useState<Array<Node<Data>>>(build);
  useEffect(() => setNodes(build()), [build]);
  const edges = useMemo<Edge[]>(
    () =>
      p.edges.map((e) => ({
        id: `${e.de}>${e.a}`,
        source: e.de,
        target: e.a,
        // Por cuál salida va lo dice el Si (Sí en verde, No en rojo y punteado); la arista no repite la etiqueta.
        ...(e.salida ? { sourceHandle: e.salida } : {}),
        type: "smoothstep",
        className: `fedge ${e.salida ? `is-${e.salida}` : ""} ${e.result ? `run-${e.result}` : ""}`,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        ariaLabel: `Conexión hacia ${p.nodes.find((n) => n.id === e.a)?.title ?? "un nodo"}${e.salida ? ` por ${e.salida === "si" ? "Sí" : "No"}` : ""}`,
      })),
    [p.edges, p.nodes],
  );
  const fitted = useRef("");
  useEffect(() => {
    if (fitted.current === p.fitKey) return;
    fitted.current = p.fitKey;
    // Al cambiar la forma del flujo, todo queda a la vista (sin acercar de más un flujo corto).
    requestAnimationFrame(() => void flow.fitView({ padding: 0.18, maxZoom: 1, duration: 200 }));
  }, [p.fitKey, flow]);

  // Si el espacio del lienzo cambia (otra ventana, otra pantalla), todo vuelve a quedar a la vista.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const seen = { w: 0, h: 0 };
    const ro = new ResizeObserver(([e]) => {
      const { width: w, height: h } = e.contentRect;
      if (Math.abs(w - seen.w) < 24 && Math.abs(h - seen.h) < 24) return;
      const first = !seen.w;
      Object.assign(seen, { w, h });
      if (first) return;
      clearTimeout(t);
      t = setTimeout(() => void flow.fitView({ padding: 0.18, maxZoom: 1, duration: 150 }), 120);
    });
    ro.observe(el);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [flow]);

  const drop = (e: DragEvent) => {
    const kind = e.dataTransfer.getData(DRAG_TYPE);
    if (!kind) return;
    e.preventDefault();
    const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    p.onDrop(kind, at.x - 110, at.y - 40);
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
        isValidConnection={(c) => c.target !== "inicio" && c.source !== c.target}
        onNodesDelete={(ns) => ns.forEach((n) => n.id !== "inicio" && p.onRemove(n.id))}
        onEdgesDelete={(es) => es.forEach((e) => p.onDisconnect(e.target))}
        onPaneClick={() => p.onSelect(null)}
        deleteKeyCode={["Delete", "Backspace"]}
        nodesFocusable
        edgesFocusable
        minZoom={0.3}
        maxZoom={1.6}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1 }}
        proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{ type: "smoothstep" }}
      >
        <Background gap={20} size={1} className="flow-canvas__dots" />
        <MiniMap pannable zoomable style={{ width: 160, height: 100 }} className="flow-canvas__map" ariaLabel="Minimapa del flujo" nodeClassName={(n) => `mini-${(n.data as Data).tone}`} />
        <Panel position="bottom-left" className="flow-canvas__tools">
          <button type="button" onClick={() => void flow.zoomIn({ duration: 150 })} aria-label="Acercar" title="Acercar">
            <Icon name="zoomIn" size={15} />
          </button>
          <button type="button" onClick={() => void flow.zoomOut({ duration: 150 })} aria-label="Alejar" title="Alejar">
            <Icon name="zoomOut" size={15} />
          </button>
          <button type="button" onClick={() => void flow.fitView({ padding: 0.18, maxZoom: 1, duration: 200 })} aria-label="Ver todo el flujo" title="Ver todo">
            <Icon name="fit" size={15} />
          </button>
          <button type="button" onClick={p.onLayout} aria-label="Ordenar el lienzo" title="Ordenar">
            <Icon name="columns" size={15} /> Ordenar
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
