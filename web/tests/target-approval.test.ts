import { describe, expect, it } from "vitest";
import { TOOLS } from "../../agent/lib/mcp/tools.js";
import { APPROVALS, LABELS } from "../server/linky/tools.js";

describe("Target Date en lote desde el chat", () => {
  it("la escritura espera la aprobación del preview de azure_task_target y ambas herramientas tienen etiqueta", () => {
    expect(APPROVALS.azure_task_target_apply.previews).toEqual(["azure_task_target"]);
    for (const n of ["azure_task_target", "azure_task_target_apply"]) {
      expect(TOOLS.some((t) => t.name === n)).toBe(true);
      expect(LABELS[n]).toBeTruthy();
    }
  });

  it("el MCP exige approved + snapshot para aplicar y arma el comando del CLI", () => {
    const preview = TOOLS.find((t) => t.name === "azure_task_target")!;
    expect(preview.toArgs({ sprint: true, set: "4102=2026-11-27" })).toEqual(["azure", "task", "target", "--sprint", "--set=4102=2026-11-27"]);
    const apply = TOOLS.find((t) => t.name === "azure_task_target_apply")!;
    expect(() => apply.toArgs({ snapshot: "h", approved: false })).toThrow(/sin aprobación/);
    expect(apply.toArgs({ snapshot: "h", approved: true })).toEqual(["azure", "task", "target", "--sprint", "--approve", "--snapshot=h"]);
  });
});
