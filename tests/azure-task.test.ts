import { writeFile } from "node:fs/promises";
import { tempDir } from "./support/tempDir.js";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeAzure, DEMO_ORG, type FakeAzure } from "../agent/lib/azure/fakeHttp.js";
import {
  applyTaskPreview,
  hashTaskPreview,
  previewTaskCreate,
  previewTaskUpdate,
  reconcileTaskPreview,
  type TaskContext,
  type TaskPreview,
} from "../agent/lib/azure/tasks.js";
import { getJournal } from "../agent/lib/apply/idempotency.js";
import { createEmptyProfile, defaultEvidence } from "../agent/lib/profile/store.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const STYLE = { title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo. Evidencia: enlace o captura.", mention: "Responsable Demo", approvedAt: "x" };
const REPO = "https://dev.azure.com/EjemploOrg/Proyecto%20Demo/_git/tablero";

async function setup(over: Partial<TaskContext> = {}) {
  const dir = await tempDir("linky-task-");
  const img = path.join(dir, "captura.png");
  await writeFile(img, PNG);
  const az = createFakeAzure();
  const ctx: TaskContext = {
    organizationUrl: DEMO_ORG,
    auth: { pat: "doble" },
    fetchImpl: az.fetch,
    style: STYLE,
    profile: null,
    evidencePolicy: defaultEvidence(),
    dateYmd: "2026-11-24",
    todayYmd: "2026-11-24",
    ...over,
  };
  const apply = (p: TaskPreview, snapshot = p.snapshotHash) => applyTaskPreview(p, { approved: true, snapshot }, { auth: ctx.auth, fetchImpl: az.fetch, dataDir: dir });
  return { dir, img, az, ctx, apply };
}

const created = (az: FakeAzure) => az.writes().filter((w) => w.method === "POST" && /workitems\/\$Task$/.test(w.path));
const patches = (az: FakeAzure, id: number) => az.writes().filter((w) => w.method === "PATCH" && w.path.endsWith(`/workitems/${id}`));
const patchValue = (body: unknown, ref: string) => (body as Array<{ path: string; value: unknown }>).find((p) => p.path === `/fields/${ref}`)?.value;

describe("azure task: crear bajo una HU", () => {
  it("propone todos los campos del equipo y crea con evidencia, imagen embebida, mención y estado", async () => {
    const { az, ctx, img, apply } = await setup();
    const p = await previewTaskCreate(
      {
        parentId: 4100,
        title: "Publicar indicadores por canal - Datos",
        description: "Se publicaron los indicadores de solicitudes por canal.",
        estimate: 3,
        completed: 2.5,
        tags: ["Equipo Datos"],
        state: "entregado",
        evidence: { text: "Tablero revisado con el equipo", links: [`${REPO}/pullrequest/57`], commits: [`${REPO}/commit/3f9c2a1b7d4e`], images: [img] },
      },
      ctx,
    );
    expect(p.blockers).toEqual([]);
    expect(p.fields).toMatchObject({
      "System.IterationPath": "Proyecto Demo\\Sprint 12",
      "System.AreaPath": "Proyecto Demo\\Datos",
      "Microsoft.VSTS.Common.Activity": "Development",
      "Custom.SubActividad": "Construcción",
      "Microsoft.VSTS.Scheduling.OriginalEstimate": 3,
      "Microsoft.VSTS.Scheduling.CompletedWork": 2.5,
      "Microsoft.VSTS.Scheduling.StartDate": "2026-11-24T12:00:00.000Z",
      "System.AssignedTo": "persona.demo@ejemplo.com",
      "System.Tags": "Equipo Datos",
    });
    expect(p.campos.find((c) => c.referencia === "Custom.SubActividad")?.origen).toMatch(/hermanas/);
    expect(p.transition).toEqual({ to: "Entregado", fields: { "Custom.FechadeEntregaReal": "2026-11-24T22:00:00.000Z" } });
    expect(String(p.fields["System.Description"])).toContain("{{adjunto:0}}");
    expect(az.writes()).toEqual([]); // el preview no escribe

    const r = await apply(p);
    expect(r).toMatchObject({ ok: true, accion: "create", workItemId: 4200 });
    const upload = az.writes().find((w) => w.path.endsWith("/_apis/wit/attachments"))!;
    expect(Buffer.from(upload.bytes!)).toEqual(PNG);
    const [post] = created(az);
    const desc = String(patchValue(post.body, "System.Description"));
    const attUrl = [...az.attachments.keys()].map((id) => `${DEMO_ORG}/_apis/wit/attachments/${id}?fileName=captura.png`)[0];
    expect(desc).toContain(`<img src="${attUrl}" alt="captura.png">`);
    expect(desc).not.toContain("{{adjunto");
    expect(desc).toContain('data-vss-mention="version:2.0,7d1f6a52-0000-4000-8000-00000000a001">@Responsable Demo</a>');
    expect(desc).toContain(`${REPO}/commit/3f9c2a1b7d4e`);
    expect(desc).toMatch(/<!--ref=[0-9a-f]{16}-->/);
    expect(desc.toLowerCase()).not.toContain("linky");
    const rels = (post.body as Array<{ path: string; value: { rel: string; url: string } }>).filter((x) => x.path === "/relations/-").map((x) => x.value);
    expect(rels.map((x) => x.rel)).toEqual(["System.LinkTypes.Hierarchy-Reverse", "AttachedFile"]);
    const [state] = patches(az, 4200);
    expect(state.body).toEqual([
      { op: "test", path: "/rev", value: 1 },
      { op: "add", path: "/fields/System.State", value: "Entregado" },
      { op: "add", path: "/fields/Custom.FechadeEntregaReal", value: "2026-11-24T22:00:00.000Z" },
    ]);
    expect(az.items.get(4200)?.fields["System.Parent"]).toBe(4100);

    const writes = az.writes().length;
    const again = await apply(p);
    expect(again.detalle[0]).toMatch(/no se duplica/);
    expect(az.writes().length).toBe(writes);
    // La misma Task en otro día es otra Task.
    const base = { parentId: 4100, title: "Atender el soporte - Datos", description: "Se atienden los casos del equipo.", estimate: 1 };
    const keys = await Promise.all(["2026-11-25", "2026-11-26", "2026-11-25"].map(async (startDate) => (await previewTaskCreate({ ...base, startDate }, ctx)).clientKey));
    expect(keys[0]).toBe(keys[2]);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("bloquea lo que rompe las reglas y pide lo que falta", async () => {
    const { az, ctx } = await setup();
    const p = await previewTaskCreate({ parentId: 4100, title: "Revisar tablero 24/11/2026", description: "Lo hizo Linky el 24 de noviembre." }, { ...ctx, style: undefined });
    const text = p.blockers.join("\n");
    expect(p.avisos.join(" ")).toMatch(/Aún no tiene un formato de Task guardado/);
    expect(text).toMatch(/El título no lleva fechas/);
    expect(text).toMatch(/La descripción no lleva fechas/);
    expect(text).toMatch(/no menciona a Linky/);
    expect(text).toMatch(/Falta Original Estimate/);
    // El frente al final del título es el formato del área, aunque el frente se llame así.
    const front = await previewTaskCreate({ parentId: 4100, title: "Revisar tablero - Linky", description: "Se revisó el tablero." }, ctx);
    expect(front.blockers.join("\n")).not.toMatch(/no menciona a Linky/);

    const underTask = await previewTaskCreate({ parentId: 4101, title: "Algo - Datos", description: "Texto." }, ctx);
    expect(underTask.blockers.join()).toMatch(/no una HU/);

    const closing = await previewTaskCreate({ parentId: 4100, title: "Algo - Datos", description: "Texto.", estimate: 1, state: "Cerrado" }, ctx);
    expect(closing.blockers.join()).toMatch(/Linky no cierra work items: el cierre lo hace el líder/);

    await expect(applyTaskPreview(p, { approved: true, snapshot: p.snapshotHash }, { auth: ctx.auth, fetchImpl: az.fetch })).rejects.toThrow(/bloqueos/);
    expect(az.writes()).toEqual([]);
  });
});

describe("azure task: estado, horas y evidencias", () => {
  it("En Planeación → En Curso → Entregado con horas, fecha de entrega real y evidencia", async () => {
    const { az, ctx, img, apply } = await setup();
    const p1 = await previewTaskUpdate({ id: 4103, state: "en_curso" }, ctx);
    expect(p1.blockers).toEqual([]);
    // La Task de ejemplo no tiene Target Date: al avanzarla se completa con su día de inicio (un sábado: avisa).
    expect(p1.campos).toEqual([
      { campo: "State", referencia: "System.State", valor: "En Planeación → En Curso", origen: "indicado" },
      { campo: "Target Date", referencia: "Microsoft.VSTS.Scheduling.TargetDate", valor: "(vacío) → 2026-11-21", origen: "día de inicio, 17:00" },
    ]);
    await apply(p1);
    expect(patches(az, 4103)[0].body).toEqual([
      { op: "test", path: "/rev", value: 3 },
      { op: "add", path: "/fields/System.State", value: "En Curso" },
      { op: "add", path: "/fields/Microsoft.VSTS.Scheduling.TargetDate", value: "2026-11-21T22:00:00.000Z" },
    ]);

    const p2 = await previewTaskUpdate(
      { id: 4103, state: "Entregado", addHours: 2.5, evidence: { text: "Tablero publicado", commits: [`${REPO}/commit/aa11bb22cc33`], images: [img] }, comment: "Queda publicado para el equipo." },
      ctx,
    );
    expect(p2.blockers).toEqual([]);
    expect(p2.expectedRev).toBe(4);
    expect(p2.mostrarAlUsuario.join("\n")).toMatch(/Completed Work: 0 → 2.5/);
    await apply(p2);
    const body = patches(az, 4103)[1].body as Array<{ op: string; path: string; value: unknown }>;
    expect(body[0]).toEqual({ op: "test", path: "/rev", value: 4 });
    expect(patchValue(body, "System.State")).toBe("Entregado");
    expect(patchValue(body, "Microsoft.VSTS.Scheduling.CompletedWork")).toBe(2.5);
    expect(patchValue(body, "Custom.FechadeEntregaReal")).toBe("2026-11-24T22:00:00.000Z");
    const desc = String(patchValue(body, "System.Description"));
    expect(desc.startsWith("<div>Publicar el tablero y dar acceso al equipo.</div>")).toBe(true); // conserva lo que había
    expect(desc).toMatch(/<img src="https:\/\/dev\.azure\.com\/EjemploOrg\/_apis\/wit\/attachments\/[^"]+" alt="captura.png">/);
    expect(body.some((x) => x.path === "/relations/-" && (x.value as { rel: string }).rel === "AttachedFile")).toBe(true);
    expect(az.items.get(4103)?.fields["System.State"]).toBe("Entregado");
  });

  it("no cierra, no entrega contra su política ni registra entregas futuras", async () => {
    const profile = createEmptyProfile({
      azure: { organizationUrl: DEMO_ORG, project: "Proyecto Demo", defaultTags: [] },
      workContext: { occupation: "Analista de datos", projectContext: "Tableros" },
      responsibility: {},
    });
    profile.taskDelivery = "leader_or_third_party";
    const { ctx } = await setup({ profile });
    expect((await previewTaskUpdate({ id: 4102, state: "cerrar" }, ctx)).blockers.join()).toMatch(/Linky no cierra work items: el cierre lo hace el líder/);
    expect((await previewTaskUpdate({ id: 4102, state: "entregado" }, ctx)).blockers.join()).toMatch(/taskDelivery/);
    expect((await previewTaskUpdate({ id: 4102, deliveryDate: "2026-12-01" }, { ...ctx, profile: null })).blockers.join()).toMatch(/no puede ser futura/);
  });
});

describe("azure task: un video como evidencia", () => {
  it("va con la misma vista previa y aprobación: se sube como adjunto y la descripción lleva su enlace, no una imagen rota", async () => {
    const { az, ctx, img, dir, apply } = await setup();
    const clip = path.join(dir, "demo.mp4");
    const bytes = Buffer.alloc(3 * 1024 * 1024, 7);
    await writeFile(clip, bytes);
    const p = await previewTaskUpdate({ id: 4102, addHours: 1, evidence: { images: [img, clip] } }, ctx);
    expect(p.blockers).toEqual([]);
    expect(p.mostrarAlUsuario.join("\n")).toMatch(/1 imagen\(es\) \(captura\.png, 1 KB\).*1 video\(s\) \(demo\.mp4, 3072 KB\) que se suben como adjunto, con su enlace en la descripción/);
    expect(az.writes()).toEqual([]);
    await apply(p);
    const uploads = az.writes().filter((w) => /_apis\/wit\/attachments/.test(w.path));
    expect(uploads).toHaveLength(2);
    const [patch] = patches(az, 4102);
    const description = String(patchValue(patch.body, "System.Description"));
    expect(description).toMatch(/<img src="https:[^"]+" alt="captura\.png">/);
    expect(description).toMatch(/<a href="https:[^"]+">Video: demo\.mp4<\/a>/);
    expect((patch.body as Array<{ path: string; value: { rel?: string } }>).filter((x) => x.value?.rel === "AttachedFile")).toHaveLength(2);
  });

  it("si cambia después de aprobarlo no se escribe, y los límites de Azure y del perfil se avisan en la vista previa", async () => {
    const { az, ctx, dir, apply } = await setup();
    const clip = path.join(dir, "demo.mp4");
    await writeFile(clip, Buffer.alloc(2048, 7));
    const p = await previewTaskUpdate({ id: 4102, addHours: 1, evidence: { images: [clip] } }, ctx);
    await writeFile(clip, Buffer.alloc(2048, 8));
    await expect(apply(p)).rejects.toThrow(/evidencia demo\.mp4 cambió/);
    const blockers = async (file: string, policy = ctx.evidencePolicy) => (await previewTaskUpdate({ id: 4102, addHours: 1, evidence: { images: [file] } }, { ...ctx, evidencePolicy: policy })).blockers.join();
    expect(await blockers(clip, { ...ctx.evidencePolicy, allowVideos: false })).toMatch(/no permite videos/);
    expect(await blockers(clip, { ...ctx.evidencePolicy, maxVideoBytes: 1024 })).toMatch(/comprímelo o recórtalo/);
    const huge = path.join(dir, "enorme.mp4");
    await writeFile(huge, Buffer.alloc(61 * 1024 * 1024));
    expect(await blockers(huge)).toMatch(/pesa 61 MB y el máximo son 60 MB/);
    const old = path.join(dir, "antiguo.avi");
    await writeFile(old, Buffer.alloc(64));
    expect(await blockers(old)).toMatch(/Tipo de archivo no permitido: \.avi/);
    expect(az.writes()).toEqual([]);
  });
});

describe("azure task: un documento como evidencia", () => {
  /** Un PDF y un Word mínimos: lo que importa es su encabezado (el núcleo revisa que sean lo que dicen). */
  const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(4096, 0x20)]);
  const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(2048, 1)]);

  it("Word, Excel, PowerPoint o PDF van con la misma vista previa y aprobación: adjuntos a la Task y con su enlace en la descripción", async () => {
    const { az, ctx, img, dir, apply } = await setup();
    const pdf = path.join(dir, "informe.pdf");
    const docx = path.join(dir, "acta.docx");
    await writeFile(pdf, PDF);
    await writeFile(docx, DOCX);
    const p = await previewTaskUpdate({ id: 4102, addHours: 1, evidence: { images: [img, pdf, docx] } }, ctx);
    expect(p.blockers).toEqual([]);
    expect(p.mostrarAlUsuario.join("\n")).toMatch(/1 imagen\(es\) \(captura\.png, 1 KB\).*2 documento\(s\) \(informe\.pdf, 5 KB; acta\.docx, 3 KB\) que se suben como adjunto, con su enlace en la descripción/);
    expect(az.writes()).toEqual([]);
    const r = await apply(p);
    expect(r.detalle.join(" ")).toMatch(/1 imagen\(es\), 2 documento\(s\) adjunto\(s\)/);
    const uploads = az.writes().filter((w) => /_apis\/wit\/attachments/.test(w.path));
    expect(uploads).toHaveLength(3);
    const [patch] = patches(az, 4102);
    const description = String(patchValue(patch.body, "System.Description"));
    expect(description).toMatch(/<a href="https:[^"]+">Documento: informe\.pdf<\/a>/);
    expect(description).toMatch(/<a href="https:[^"]+">Documento: acta\.docx<\/a>/);
    expect(description).not.toMatch(/<img[^>]+informe/);
    expect((patch.body as Array<{ path: string; value: { rel?: string } }>).filter((x) => x.value?.rel === "AttachedFile")).toHaveLength(3);
  });

  it("una Task nueva también lo lleva; lo que no es lo que dice, va vacío, pasa de 60 MB o no lo permite el perfil se frena en la vista previa", async () => {
    const { az, ctx, dir, apply } = await setup();
    const pdf = path.join(dir, "informe.pdf");
    await writeFile(pdf, PDF);
    const made = await previewTaskCreate({ parentId: 4100, title: "Documentar el cierre del tablero - Datos", description: "Se documentó el cierre del tablero.", estimate: 1, evidence: { images: [pdf] } }, ctx);
    expect(made.blockers).toEqual([]);
    await apply(made);
    expect(az.writes().filter((w) => /_apis\/wit\/attachments/.test(w.path))).toHaveLength(1);

    const blockers = async (file: string, policy = ctx.evidencePolicy) => (await previewTaskUpdate({ id: 4102, addHours: 1, evidence: { images: [file] } }, { ...ctx, evidencePolicy: policy })).blockers.join();
    const fake = path.join(dir, "programa.pdf");
    await writeFile(fake, Buffer.from("MZ\x90\x00 no es un PDF"));
    expect(await blockers(fake)).toMatch(/^Documento .*programa\.pdf: El contenido no es un PDF/);
    const empty = path.join(dir, "vacio.xlsx");
    await writeFile(empty, Buffer.alloc(0));
    expect(await blockers(empty)).toMatch(/El documento está vacío/);
    expect(await blockers(pdf, { ...ctx.evidencePolicy, allowDocuments: false })).toMatch(/no permite documentos/);
    expect(await blockers(pdf, { ...ctx.evidencePolicy, maxDocumentBytes: 1024 })).toMatch(/pesa 1 MB y el máximo son 0 MB/);
    const huge = path.join(dir, "enorme.pptx");
    await writeFile(huge, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(61 * 1024 * 1024)]));
    expect(await blockers(huge)).toMatch(/pesa 62 MB y el máximo son 60 MB/);
    const macro = path.join(dir, "macros.xlsm");
    await writeFile(macro, DOCX);
    expect(await blockers(macro)).toMatch(/Tipo de archivo no permitido: \.xlsm/);
  });
});

describe("azure task: aprobación con huella", () => {
  it("rechaza sin escribir si la huella no coincide, si el preview se editó, si la Task cambió o si la imagen cambió", async () => {
    const { az, ctx, img, dir, apply } = await setup();
    const p = await previewTaskUpdate({ id: 4102, addHours: 1, evidence: { images: [img] } }, ctx);
    expect(p.blockers).toEqual([]);

    await expect(applyTaskPreview(p, { approved: false, snapshot: p.snapshotHash }, { auth: ctx.auth, fetchImpl: az.fetch, dataDir: dir })).rejects.toThrow(/sin aprobación/);
    await expect(apply(p, "otra-huella")).rejects.toThrow(/no coincide/);

    const edited: TaskPreview = JSON.parse(JSON.stringify(p));
    edited.fields["Microsoft.VSTS.Scheduling.CompletedWork"] = 40;
    await expect(apply(edited, p.snapshotHash)).rejects.toThrow(/cambió después de generarse/);
    edited.snapshotHash = hashTaskPreview(edited); // aunque recalcule la huella, no es la que la persona aprobó
    await expect(apply(edited, p.snapshotHash)).rejects.toThrow(/no coincide/);

    await writeFile(img, Buffer.concat([PNG, Buffer.from([0])]));
    await expect(apply(p)).rejects.toThrow(/evidencia captura.png cambió/);
    await writeFile(img, PNG);

    az.items.get(4102)!.rev += 1; // alguien editó la Task después del preview
    await expect(apply(p)).rejects.toThrow(/cambió desde el preview/);
    expect(az.writes()).toEqual([]);
    expect(await getJournal(p.clientKey, dir)).toBeUndefined();
  });

  it("respuesta perdida al crear: queda incierta, no se repite y reconcile la encuentra", async () => {
    const { az, ctx, dir, apply } = await setup();
    const p = await previewTaskCreate({ parentId: 4100, title: "Documentar consulta por canal - Datos", description: "Se documentó la consulta.", estimate: 1, completed: 1 }, ctx);
    expect(p.blockers).toEqual([]);
    az.failNext({ method: "POST", path: /workitems\/\$Task$/, result: "network", when: "after" });
    await expect(apply(p)).rejects.toThrow(/incierta/);
    expect((await getJournal(p.clientKey, dir))?.status).toBe("unknown");
    await expect(apply(p)).rejects.toThrow(/reconcile/);
    expect(created(az).length).toBe(1);

    const rec = await reconcileTaskPreview(p, { auth: ctx.auth, fetchImpl: az.fetch, dataDir: dir });
    expect(rec[0]).toMatchObject({ estado: "reconciled", workItemId: 4200 });
    const again = await apply(p);
    expect(again.detalle[0]).toMatch(/no se duplica/);
    expect(created(az).length).toBe(1);
  });

  it("si la creación no llegó a Azure, reconcile lo verifica y permite aplicar de nuevo", async () => {
    const { az, ctx, dir, apply } = await setup();
    const p = await previewTaskCreate({ parentId: 4100, title: "Validar cifras por canal - Datos", description: "Se validaron las cifras.", estimate: 1 }, ctx);
    az.failNext({ method: "POST", path: /workitems\/\$Task$/, result: "network", when: "before" });
    await expect(apply(p)).rejects.toThrow(/incierta/);
    const rec = await reconcileTaskPreview(p, { auth: ctx.auth, fetchImpl: az.fetch, dataDir: dir });
    expect(rec[0].estado).toMatch(/se puede aplicar de nuevo/);
    expect((await apply(p)).workItemId).toBe(4200);
    expect((await getJournal(p.clientKey, dir))?.status).toBe("completed");
  });

  it("si reconcile no puede leer una Task hija de la HU, la escritura sigue incierta (no se libera)", async () => {
    const { az, ctx, dir, apply } = await setup();
    const p = await previewTaskCreate({ parentId: 4100, title: "Revisar cifras por canal - Datos", description: "Se revisaron las cifras.", estimate: 1 }, ctx);
    az.failNext({ method: "POST", path: /workitems\/\$Task$/, result: "network", when: "before" });
    await expect(apply(p)).rejects.toThrow(/incierta/);
    az.failNext({ method: "GET", path: /workitems\/(?!4100$)\d+$/, result: "network" });
    const rec = await reconcileTaskPreview(p, { auth: ctx.auth, fetchImpl: az.fetch, dataDir: dir });
    expect(rec[0].estado).toMatch(/sigue incierto/);
    expect((await getJournal(p.clientKey, dir))?.status).toBe("unknown");
    await expect(apply(p)).rejects.toThrow(/reconcile/);
  });
});
