/** Papelera de Azure: solo se borra el work item del preview, con su huella y sin cambios desde entonces. Sin red. */
import { describe, expect, it } from "vitest";
import { previewRecycle, recycleWorkItem } from "../agent/lib/azure/recycle.js";
import { LinkyError } from "../agent/lib/cli/output.js";
import { TOOLS } from "../agent/lib/mcp/tools.js";

const ORG = "https://dev.azure.com/EjemploOrg";

function fakeAzure() {
  const items = new Map<number, { rev: number; fields: Record<string, unknown> }>([
    [41, { rev: 2, fields: { "System.WorkItemType": "Task", "System.Title": "Task de prueba", "System.State": "To Do", "System.TeamProject": "Proyecto Demo" } }],
    [42, { rev: 5, fields: { "System.WorkItemType": "Task", "System.Title": "Otra Task", "System.State": "To Do", "System.TeamProject": "Proyecto Demo" } }],
  ]);
  const deletes: number[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const id = Number(/workitems\/(\d+)/.exec(String(url))?.[1]);
    if (init?.method === "DELETE") {
      deletes.push(id);
      items.delete(id);
      return new Response("{}", { status: 200 });
    }
    const item = items.get(id);
    return item ? new Response(JSON.stringify({ id, ...item }), { status: 200, headers: { "content-type": "application/json" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  return { items, deletes, access: { organizationUrl: ORG, auth: { pat: "pat-sintetico-0000000000000000" }, fetchImpl } };
}

describe("azure delete con huella", () => {
  it("rechaza sin huella, con la huella de otro work item o si cambió; con la del preview lo envía a la papelera", async () => {
    const az = fakeAzure();
    const p41 = await previewRecycle(az.access, 41);
    const p42 = await previewRecycle(az.access, 42);
    expect(p41.preview).toMatchObject({ id: 41, title: "Task de prueba", rev: 2 });
    expect(p41.mostrarAlUsuario[0]).toBe("Enviar a la papelera de Azure #41 (Task): Task de prueba");
    expect(p41.snapshotHash).not.toBe(p42.snapshotHash);

    await expect(recycleWorkItem(az.access, 41, undefined)).rejects.toThrow(/--snapshot/);
    const otherId = recycleWorkItem(az.access, 41, p42.snapshotHash);
    await expect(otherId).rejects.toBeInstanceOf(LinkyError);
    await expect(otherId).rejects.toMatchObject({ siguiente: "npm run linky -- azure delete --id 41" });

    az.items.get(41)!.rev = 3; // alguien lo editó después del preview
    await expect(recycleWorkItem(az.access, 41, p41.snapshotHash)).rejects.toThrow(/huella no coincide/);
    expect(az.deletes).toEqual([]);

    const fresh = await previewRecycle(az.access, 41);
    expect(await recycleWorkItem(az.access, 41, fresh.snapshotHash)).toMatchObject({ ok: true, deleted: { id: 41 }, verify: "GET → HTTP 404", recycleBin: true });
    expect(az.deletes).toEqual([41]);
  });

  it("MCP: borrar exige approved y snapshot; sin approved es el preview", () => {
    const t = TOOLS.find((x) => x.name === "azure_delete")!;
    expect(t.toArgs({ id: 41 })).toEqual(["azure", "delete", "--id=41"]);
    expect(() => t.toArgs({ id: 41, approved: true })).toThrow(/snapshot/);
    expect(t.toArgs({ id: 41, approved: true, snapshot: "h" })).toEqual(["azure", "delete", "--id=41", "--approve", "--snapshot=h"]);
  });
});
