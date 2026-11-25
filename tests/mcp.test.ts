import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { argvHelpers } from "../agent/lib/cli/args.js";
import { TOOLS, jsonSchema } from "../agent/lib/mcp/tools.js";

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

describe("herramientas MCP", () => {
  it("nombres únicos y esquemas JSON válidos", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of TOOLS) {
      const s = jsonSchema(t);
      expect(s.type).toBe("object");
      for (const r of s.required) expect(Object.keys(t.properties)).toContain(r);
    }
  });

  it("traduce parámetros a argumentos del CLI (--opcion=valor)", () => {
    expect(tool("ripor_preview").toArgs({ date: "2026-11-04", auto: true, evidence: ["https://a", "https://b"], under_hours: "cita médica", hours: 4 })).toEqual([
      "ripor", "preview", "--date=2026-11-04", "--auto", "--evidence=https://a", "--evidence=https://b", "--hours=4", "--under-hours=cita médica",
    ]);
    expect(tool("mail_day").toArgs({ box: "received" })).toEqual(["mail", "day", "--received"]);
    expect(tool("chat_draft").toArgs({ kind: "cierre", date: "2026-11-04" })).toEqual(["chat", "draft", "--cierre", "--date=2026-11-04"]);
    expect(tool("azure_delete").toArgs({ id: "5" })).toEqual(["azure", "delete", "--id=5"]);
    expect(
      tool("azure_task_preview").toArgs({ parent: 4100, title: "Publicar tablero - Datos", estimate: 3, state: "entregado", fields: ["Custom.TicketAsociado=SOL-1"], commits: ["https://c/1", "https://c/2"], images: ["a.png"] }),
    ).toEqual([
      "azure", "task", "preview", "--parent=4100", "--title=Publicar tablero - Datos", "--estimate=3",
      "--field=Custom.TicketAsociado=SOL-1", "--state=entregado", "--commit=https://c/1", "--commit=https://c/2", "--image=a.png",
    ]);
    expect(tool("azure_task_preview").toArgs({ id: 4103, hours: 1.5, delivery_date: "2026-11-24" })).toEqual(["azure", "task", "preview", "--id=4103", "--hours=1.5", "--delivery-date=2026-11-24"]);
  });

  it("un valor que parece opción no se convierte en otra opción del CLI", () => {
    const args = tool("ripor_preview").toArgs({ notes: "--approve", date: "2026-11-04" });
    expect(args).toEqual(["ripor", "preview", "--date=2026-11-04", "--notes=--approve"]);
    const a = argvHelpers(["node", "main", ...args]);
    expect(a.has("--approve")).toBe(false);
    expect(a.arg("--notes")).toBe("--approve");
    expect(a.arg("--date")).toBe("2026-11-04");
    expect(argvHelpers(["node", "main", "--field", "A=1", "--field=B=2"]).all("--field")).toEqual(["A=1", "B=2"]);
  });

  it("rechaza parámetros con el tipo equivocado", () => {
    expect(() => tool("azure_hus").toArgs({ days: "muchos" })).toThrow(/days inválido/);
    expect(() => tool("mail_day").toArgs({ box: "spam" })).toThrow(/sent \| received \| all/);
    expect(() => tool("linky_day").toArgs({ all: "true" })).toThrow(/all inválido/);
    expect(() => tool("ripor_preview").toArgs({ evidence: [1, 2] })).toThrow(/evidence inválido/);
    expect(() => tool("azure_day_preview").toArgs({ day: {}, intents: { a1: "cerrado" } })).toThrow(/Linky no cierra work items/);
    expect(() => tool("azure_day_preview").toArgs({ day: {}, intents: { a1: "terminado" } })).toThrow(/planeado \| en_curso \| entregado|intents inválido/);
    expect(tool("azure_day_preview").properties.intents.additionalProperties).toEqual({ type: "string", enum: ["planeado", "en_curso", "entregado"] });
    expect(tool("azure_task_preview").toArgs({ id: 4103, hours: "1,5" })).toEqual(["azure", "task", "preview", "--id=4103", "--hours=1,5"]);
  });

  it("las escrituras exigen approved=true y snapshot", () => {
    expect(() => tool("ripor_apply").toArgs({ snapshot: "h", approved_by: "x", approved: false })).toThrow(/sin aprobación/);
    expect(() => tool("chat_send").toArgs({ approved: true })).toThrow(/snapshot/);
    expect(tool("azure_hours_apply").toArgs({ snapshot: "h", approved: true })).toEqual(["azure", "hours", "--apply", "--approve", "--snapshot=h"]);
    expect(() => tool("azure_task_apply").toArgs({ snapshot: "h" })).toThrow(/sin aprobación/);
    expect(tool("azure_task_apply").toArgs({ snapshot: "h", approved: true })).toEqual(["azure", "task", "apply", "--approve", "--snapshot=h"]);
    expect(tool("ripor_apply").toArgs({ snapshot: "h", approved_by: "persona", approved: true })).toEqual(["ripor", "apply", "--approve", "--snapshot=h", "--by=persona"]);
  });
});

describe("servidor MCP (stdio)", () => {
  it("initialize, tools/list y método desconocido; se cierra con el cliente", async () => {
    const root = path.resolve(__dirname, "..");
    const srv = spawn(process.execPath, [path.join(root, "node_modules/tsx/dist/cli.mjs"), path.join(root, "agent/lib/mcp/server.ts")], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
    const rl = createInterface({ input: srv.stdout! });
    const waiting = new Map<number, (m: any) => void>();
    rl.on("line", (l) => {
      const m = JSON.parse(l);
      waiting.get(m.id)?.(m);
    });
    const call = (id: number, method: string, params?: unknown) =>
      new Promise<any>((res) => {
        waiting.set(id, res);
        srv.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    const init = await call(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.result.serverInfo.name).toBe("linky");
    expect(init.result.capabilities.tools).toBeDefined();
    const list = await call(2, "tools/list");
    expect(list.result.tools.length).toBe(TOOLS.length);
    expect(list.result.tools[0].inputSchema.type).toBe("object");
    const bad = await call(3, "metodo/raro");
    expect(bad.error.code).toBe(-32601);
    // Una regla del producto rechazada antes del CLI sale con el mismo JSON de error del CLI.
    const close = await call(4, "tools/call", { name: "azure_day_preview", arguments: { day: { date: "2026-11-24", activities: [] }, intents: { a1: "cerrado" } } });
    expect(close.result.isError).toBe(true);
    const err = JSON.parse(close.result.content[0].text);
    expect(err).toMatchObject({ ok: false, siguiente: `npm run linky -- preview --day <json> --intents '{"a1":"entregado"}'` });
    expect(err.error).toMatch(/Linky no cierra work items: el cierre lo hace el líder/);
    srv.stdin!.end();
    const code = await new Promise((r) => srv.on("close", r));
    expect(code).toBe(0);
  }, 60_000);
});
