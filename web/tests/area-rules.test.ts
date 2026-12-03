import { describe, expect, it } from "vitest";
import { TOOLS } from "../../agent/lib/mcp/tools.js";
import { planLocal, summarizeLocal } from "../server/chat/local.js";
import { APPROVALS, LABELS } from "../server/linky/tools.js";

describe("reglas del área desde el chat", () => {
  it("report_rules es de solo lectura, tiene etiqueta y sin proveedor de IA se pide con «reglas»", () => {
    expect(TOOLS.some((t) => t.name === "report_rules")).toBe(true);
    expect(LABELS.report_rules).toBeTruthy();
    expect(Object.values(APPROVALS).flatMap((a) => a.previews)).not.toContain("report_rules");
    expect(planLocal("¿cumplo las reglas del área?", "America/Bogota")).toMatchObject({ kind: "tool", name: "report_rules", input: {} });
  });

  it("el resumen sin proveedor de IA dice cada regla, su estado y el arreglo de las que no cumple", () => {
    const text = summarizeLocal("report_rules", {
      sprints: [{ proyecto: "Proyecto Demo", sprint: "Sprint 12" }],
      reglas: [
        { codigo: "E5", regla: "Toda Task entregada tiene entrega planeada.", estado: "no cumple", hallazgos: [{ mensaje: "E5: #4101." }], arreglo: "azure task target --sprint" },
        { codigo: "A4", regla: "Planeación y En Curso con entrega planeada.", estado: "cumple", hallazgos: [] },
        { codigo: "ENTREGA_REAL", regla: "Fecha de entrega real.", estado: "no aplica", hallazgos: [] },
        { codigo: "CECO", regla: "Código de las HU.", estado: "sin leer", hallazgos: [], nota: "sin red" },
      ],
    })!;
    expect(text).toMatch(/^1 regla\(s\) del área sin cumplir en Sprint 12 \(Proyecto Demo\)\./);
    expect(text).toContain("- **E5** · **No cumple**: Toda Task entregada tiene entrega planeada.\n  E5: #4101.\n  Arreglo: azure task target --sprint");
    expect(text).toContain("- **A4** · Cumple");
    expect(text).toContain("- **ENTREGA_REAL** · No aplica");
    expect(text).toContain("- **CECO** · Sin leer: Código de las HU. (sin red)");
  });
});
