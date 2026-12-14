import { describe, expect, it } from "vitest";
import { INTERRUPTED_NOTICE, INTERRUPTED_TOOL, closeInterrupted } from "../server/chat/engine.js";
import type { UiMessage } from "../shared/protocol.js";

describe("un turno cortado no queda «en curso» para siempre", () => {
  const transcript = (): UiMessage[] => [
    { id: "u1", role: "user", createdAt: 1, text: "¿cómo está mi Azure?", attachments: [] },
    {
      id: "a1",
      role: "assistant",
      createdAt: 2,
      parts: [
        { type: "tool", id: "t1", name: "report_rules", label: "Reglas", status: "done", output: "{}" },
        { type: "tool", id: "t2", name: "linky_alerts", label: "Avisos", status: "running" },
      ],
    },
  ];

  it("la herramienta queda detenida y se avisa una sola vez", () => {
    const t = transcript();
    expect(closeInterrupted(t, true)).toBe(true);
    const parts = t[1].parts!;
    expect(parts[0]).toMatchObject({ status: "done" });
    expect(parts[1]).toMatchObject({ status: "error", output: INTERRUPTED_TOOL });
    expect(parts.filter((p) => p.type === "notice")).toEqual([{ type: "notice", tone: "info", text: INTERRUPTED_NOTICE }]);
    expect(closeInterrupted(t, true)).toBe(false);
    expect(parts.filter((p) => p.type === "notice")).toHaveLength(1);
  });

  it("sin herramientas en curso no cambia nada", () => {
    const t = transcript();
    (t[1].parts![1] as { status: string }).status = "done";
    expect(closeInterrupted(t, true)).toBe(false);
    expect(t[1].parts).toHaveLength(2);
  });
});
