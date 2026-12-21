import { childWorkItemIds, type AzureClient, type WorkItem } from "../azure/client.js";
import { areaCecoFromProject, checkHuTitle } from "../azure/ceco.js";
import { escapeHtml } from "../azure/html.js";
import { fieldYmd, START_DATE_REF, startDateAt, TARGET_DATE_REF, targetDateAt } from "../azure/targetDate.js";
import { deliveryField, huParentNote, ruleNote } from "../azure/taskRules.js";
import { todayYmd } from "../planning/dates.js";
import { attachmentKind, linkyClientKeyMarker, prepareLocalAttachment } from "../azure/attachments.js";
import { inferFromSiblings, pickWritableFields } from "../azure/fields.js";
import { commonlyFilledButMissing, fieldUsage } from "../azure/fieldUsage.js";
import { canTransition, rejectCloseIntents, resolveTargetState, type DeliveryIntent } from "../azure/states.js";
import { canClose, canCreateHu, outOfScope, writeScope } from "../azure/scope.js";
import type { ApplyPreview, DayPlan, LinkyProfile, PlannedChange, AttachmentPlan, ProcessMeta } from "../types.js";
import { buildClientKey, hashPreviewSnapshot } from "./idempotency.js";
import { jsonHash } from "../security/hash.js";

/**
 * Campos que las reglas del área exigen al avanzar un work item y que le faltan: Target Date (el día de su inicio;
 * E5/A4) y, al entregarlo, la fecha de entrega real del día del plan (E2/E8), si el proceso los tiene.
 * `desired`: lo que ya se va a escribir (no se pisa).
 */
function areaFieldsOnAdvance(
  meta: ProcessMeta,
  current: WorkItem,
  /** true si el plan entrega el work item (y su política lo permite). */
  deliver: boolean,
  planDate: string,
  desired: Record<string, unknown> = {},
): { fields: Record<string, unknown>; notes: string[] } {
  const fields: Record<string, unknown> = {};
  const notes: string[] = [];
  const has = (ref: string) => meta.fields.some((f) => f.referenceName === ref);
  if (has(TARGET_DATE_REF) && desired[TARGET_DATE_REF] === undefined && !fieldYmd(current.fields[TARGET_DATE_REF])) {
    const start = fieldYmd(current.fields[START_DATE_REF]);
    const day = start ?? planDate;
    fields[TARGET_DATE_REF] = targetDateAt(day);
    // Regla del área: inicio y entrega planeada el mismo día.
    if (!start && has(START_DATE_REF) && desired[START_DATE_REF] === undefined) fields[START_DATE_REF] = startDateAt(day);
    notes.push(`no tiene Target Date (entrega planeada); se completa con ${day} (17:00) para que el área pueda cerrarla${fields[START_DATE_REF] ? ", con el inicio el mismo día" : ""}.`);
  }
  const df = deliveryField(meta);
  if (deliver && df && desired[df.referenceName] === undefined && !fieldYmd(current.fields[df.referenceName])) {
    if (planDate > todayYmd()) notes.push(`no se registra ${df.name} futura (${planDate}): se completa el día de la entrega.`);
    else {
      fields[df.referenceName] = targetDateAt(planDate);
      notes.push(`al entregarla se registra ${df.name} ${planDate} (regla del área: sin ella la entrega no cuenta).`);
    }
  }
  return { fields, notes };
}

export type PreviewOptions = {
  /** planeado | en_curso | entregado por actividad. `cerrado` se rechaza: Linky no cierra work items. */
  intents?: Record<string, DeliveryIntent>;
  allowHuCreate?: boolean;
};

export async function previewDayChanges(
  profile: LinkyProfile,
  plan: DayPlan,
  client: AzureClient,
  options: PreviewOptions = {},
): Promise<ApplyPreview> {
  const access = writeScope();
  rejectCloseIntents(options.intents, canClose(access));
  if (plan.missingQuestions.length) {
    const empty = {
      generatedAt: new Date().toISOString(),
      changes: [] as PlannedChange[],
      humanSummary: [
        "No se generó preview de apply: faltan datos.",
        ...plan.missingQuestions.map((q) => `• ${q}`),
      ],
      requiresExplicitApproval: true as const,
      snapshotHash: "",
    };
    empty.snapshotHash = hashPreviewSnapshot(empty);
    return empty;
  }

  const changes: PlannedChange[] = [];
  const summary: string[] = [
    `Preview para ${plan.date} (proyecto=${profile.azure.project})`,
    `Contexto: ${profile.workContext.occupation} — ${profile.workContext.projectContext.slice(0, 120)}`,
    "Estados: planeación / en curso / entregado. Linky no cierra work items: el cierre lo hace el líder del equipo.",
  ];

  for (const act of plan.activities) {
    const tags = [
      ...profile.azure.defaultTags,
      profile.responsibility.responsibleTag,
    ]
      .filter(Boolean)
      .join("; ");
    const hoursActual = act.minutesSpent != null ? act.minutesSpent / 60 : undefined;
    const hoursEstimate = act.minutesEstimate != null ? act.minutesEstimate / 60 : undefined;
    const mention = profile.responsibility.responsibleMention
      ? `\nResponsable: ${profile.responsibility.responsibleMention}`
      : "";
    const evidenceBlock = [
      ...act.evidenceLinks.map((l) => `Link: ${l}`),
      ...act.meetingOrCallLinks.map((l) => `Reunión/llamada: ${l}`),
      ...act.evidenceImages.map((i) => `${{ Video: "Video", Documento: "Documento", Imagen: "Foto" }[attachmentKind(i)]}: ${i}`),
    ].join("\n");

    const typeName = String(act.workItemType);
    const meta = profile.processCache?.[typeName] ?? (await client.getProcessMeta(typeName));
    // Entrega del plan que sí se aplica (la política taskDelivery puede dejarla al líder o a un tercero).
    const delivers = (intent: DeliveryIntent) => {
      if (intent !== "entregado" || (profile.taskDelivery === "leader_or_third_party" && typeName === "Task")) return false;
      const r = resolveTargetState(meta, intent);
      return Boolean(r.state && !r.isCloseLike && !r.needsConfirmation);
    };

    const attachmentPlans: AttachmentPlan[] = [];
    for (const img of act.evidenceImages) {
      if (/^https?:\/\//i.test(img)) {
        summary.push(`Imagen URL no se sube automáticamente: ${img}`);
        continue;
      }
      try {
        const prepared = await prepareLocalAttachment(img, profile.evidence);
        attachmentPlans.push({
          localPath: prepared.localPath,
          fileName: prepared.fileName,
          contentType: prepared.contentType,
          byteLength: prepared.byteLength,
        });
      } catch (e) {
        summary.push(`Adjunto omitido (${img}): ${(e as Error).message}`);
      }
    }

    const baseDesired: Record<string, unknown> = {};
    if (tags) baseDesired["System.Tags"] = tags;
    if (hoursActual != null) baseDesired["Microsoft.VSTS.Scheduling.CompletedWork"] = Number(hoursActual.toFixed(2));
    if (hoursEstimate != null) baseDesired["Microsoft.VSTS.Scheduling.OriginalEstimate"] = Number(hoursEstimate.toFixed(2));
    if (profile.responsibility.assignedDisplayName || profile.azure.identityDisplayName) {
      baseDesired["System.AssignedTo"] =
        profile.responsibility.assignedDisplayName ?? profile.azure.identityDisplayName;
    }

    if (act.workItemId) {
      const scope = `${profile.azure.organizationUrl}/${profile.azure.project}`;
      if (act.stateOnly) {
        summary.push(`#${act.workItemId}: solo cambio de estado (no se reescriben campos).`);
        // Reglas del área al avanzar de estado: sin Target Date no se puede cerrar ni planear (se completa con el día de
        // inicio) y una entrega sin fecha de entrega real no cuenta (se completa con el día del plan).
        const intent = options.intents?.[act.id];
        if (intent) {
          try {
            const cur = await client.getWorkItem(act.workItemId);
            const fill = areaFieldsOnAdvance(meta, cur, delivers(intent), plan.date);
            if (Object.keys(fill.fields).length) {
              changes.push({
                op: "update",
                workItemId: act.workItemId,
                clientKey: buildClientKey(["update-target", plan.date, `${profile.azure.organizationUrl}/${profile.azure.project}`, act.workItemId, jsonHash(fill.fields, 12)]),
                fields: fill.fields,
                expectedRev: cur.rev,
              });
              summary.push(...fill.notes.map((n) => `#${act.workItemId}: ${n}`));
            }
          } catch {
            /* sin lectura no se completa: azure_task_target y azure_task_preview lo corrigen después */
          }
        }
      } else {
        // Leer el item: las horas se SUMAN a las que ya tiene y la revisión leída protege contra cambios ajenos.
        let current: WorkItem | undefined;
        try {
          current = await client.getWorkItem(act.workItemId);
        } catch (e) {
          summary.push(`No se pudo leer #${act.workItemId}: ${(e as Error).message}`);
          continue;
        }
        const outside = access && client.whoAmI ? outOfScope(access, await client.whoAmI(), act.workItemId, current.fields) : null;
        if (outside) {
          summary.push(`No se cambia ${outside}`);
          continue;
        }
        const desired: Record<string, unknown> = { ...baseDesired, ...(act.fields ?? {}) };
        const completedRef = "Microsoft.VSTS.Scheduling.CompletedWork";
        if (hoursActual != null && act.fields?.[completedRef] === undefined) {
          const before = Number(current.fields[completedRef] ?? 0) || 0;
          desired[completedRef] = Number((before + hoursActual).toFixed(2));
          summary.push(`#${act.workItemId}: horas completadas ${before} → ${desired[completedRef]} (+${Number(hoursActual.toFixed(2))}).`);
        }
        const intent = options.intents?.[act.id];
        if (intent) {
          const fill = areaFieldsOnAdvance(meta, current, delivers(intent), plan.date, desired);
          Object.assign(desired, fill.fields);
          summary.push(...fill.notes.map((n) => `#${act.workItemId}: ${n}`));
        }
        // La descripción existente NO se toca salvo que la actividad traiga una explícita; el resumen y la
        // evidencia del día van como comentario.
        if (typeof act.fields?.["System.Description"] !== "string") delete desired["System.Description"];
        else summary.push(`#${act.workItemId}: se REEMPLAZA la descripción por la indicada.`);
        if (typeof desired["System.History"] !== "string") {
          desired["System.History"] = `<div>${escapeHtml(act.shortDescription)}</div>${
            evidenceBlock || mention ? `<pre>${escapeHtml(evidenceBlock)}${escapeHtml(mention)}</pre>` : ""
          }`;
        }
        const picked = pickWritableFields(meta, desired);
        for (const s of picked.skipped) summary.push(`Omitido en #${act.workItemId}: ${s}`);
        // Un comentario vacío pedido explícitamente = cambio de campos sin comentario.
        const history = picked.applied["System.History"];
        if (typeof history === "string" && !history.trim()) delete picked.applied["System.History"];
        const contentKey = jsonHash(picked.applied, 12);
        changes.push({
          op: "update",
          workItemId: act.workItemId,
          clientKey: buildClientKey(["update", plan.date, scope, act.workItemId, contentKey]),
          // El comentario ya va en System.History dentro de los campos.
          fields: picked.applied,
          attachments: attachmentPlans.length ? attachmentPlans : undefined,
          expectedRev: act.expectedRev ?? current.rev,
        });
        summary.push(
          `Actualizar #${act.workItemId} (${typeName}): ${act.title} — campos: ${Object.keys(picked.applied)
            .filter((k) => k !== "System.History")
            .join(", ") || "(ninguno)"}${picked.applied["System.History"] ? " + comentario" : " (sin comentario)"}.`,
        );
      }

      const intent = options.intents?.[act.id];
      // planeado | en_curso | entregado (cerrado ya se rechazó al empezar).
      if (intent) {
        if (intent === "entregado" && profile.taskDelivery === "leader_or_third_party" && typeName === "Task") {
          summary.push(`No se transiciona #${act.workItemId} a entregado: política taskDelivery`);
        } else {
          const resolved = resolveTargetState(meta, intent);
          if (resolved.isCloseLike && !(intent === "cerrado" && canClose(access) && resolved.state && !resolved.needsConfirmation)) {
            summary.push(`Bloqueado: el estado resuelto para ${intent} parece cierre (${resolved.state}).`);
          } else if (resolved.needsConfirmation || !resolved.state) {
            summary.push(`Estado para #${act.workItemId}: confirmación requerida (${resolved.reason})`);
          } else {
            changes.push({
              op: "transition",
              workItemId: act.workItemId,
              clientKey: buildClientKey(["transition", plan.date, scope, act.workItemId, resolved.state]),
              toState: resolved.state,
              comment: undefined,
              intent,
              workItemTypeHint: typeName,
            });
            summary.push(`Transicionar #${act.workItemId} → ${resolved.state} (${resolved.reason})`);
            if (!canTransition(meta, undefined, resolved.state) && meta.transitions.length) {
              summary.push(`Aviso: transición a ${resolved.state} podría no estar permitida.`);
            }
          }
        }
      }
    } else {
      if (typeName === "User Story" || /user story|historia/i.test(typeName)) {
        // Decide el rol (lo fija la web); sin él, y para owner, la política del perfil.
        if (!canCreateHu(access, profile, { organizationUrl: profile.azure.organizationUrl, project: profile.azure.project }) || !options.allowHuCreate) {
          summary.push(`No se crea HU "${act.title}": política/aprobación. Indica workItemId existente.`);
          continue;
        }
        // Título de HU: un solo CECO; el código repetido se bloquea y un CECO distinto al del área se avisa.
        const area = areaCecoFromProject(profile.azure.project);
        // Solo aplica a quien usa el formato HU_… (otros equipos titulan distinto).
        const titleCheck = /^HU[_-]/i.test(act.title) ? checkHuTitle(act.title, { area, conocidos: area ? [area] : [] }) : { problemas: [] as string[], corregido: undefined };
        if (titleCheck.problemas.some((p) => /Dos códigos|formato/.test(p))) {
          summary.push(
            `No se crea HU "${act.title}": ${titleCheck.problemas.join(" ")}${titleCheck.corregido ? ` Título corregido: ${titleCheck.corregido}.` : ""} Confirma el CECO con azure ceco --topic.`,
          );
          continue;
        }
        if (titleCheck.problemas.length) summary.push(`Aviso HU "${act.title}": ${titleCheck.problemas.join(" ")} Verifícalo con azure ceco --topic (trabajo interno = código del área; cliente = el de sus HU previas).`);
      }
      if ((typeName === "Task" || /task|tarea/i.test(typeName)) && act.parentHuId == null) {
        summary.push(`No se crea Task "${act.title}" sin parentHuId verificado.`);
        continue;
      }

      // Verificar padre existe (lectura) si hay client
      let parent: WorkItem | undefined;
      if (act.parentHuId != null) {
        try {
          parent = await client.getWorkItem(act.parentHuId);
          const parentProject = String(parent.fields["System.TeamProject"] ?? profile.azure.project);
          if (parentProject && parentProject !== profile.azure.project) {
            summary.push(`Padre HU ${act.parentHuId} no está en el proyecto ${profile.azure.project}.`);
            continue;
          }
        } catch (e) {
          summary.push(`No se pudo leer HU padre ${act.parentHuId}: ${(e as Error).message}`);
          continue;
        }
      }

      // Organización/proyecto y HU padre en la clave: el mismo título bajo otra HU u otra org es otra Task.
      const clientKey = buildClientKey([
        "create",
        plan.date,
        `${profile.azure.organizationUrl}/${profile.azure.project}`,
        act.parentHuId,
        act.id,
        act.title,
      ]);
      const descriptionHtml = `<div><p>${escapeHtml(act.shortDescription)}</p><pre>${escapeHtml(evidenceBlock)}${escapeHtml(mention)}</pre>${linkyClientKeyMarker(clientKey)}</div>`;
      const title =
        profile.workContext.titleConvention && act.kind === "planned"
          ? act.title
          : act.title;
      // Iteración/Área de la HU padre; defaults del perfil; valores explícitos de la actividad.
      const inherited: Record<string, unknown> = {};
      for (const ref of ["System.IterationPath", "System.AreaPath"]) {
        if (parent?.fields[ref] !== undefined) inherited[ref] = parent.fields[ref];
      }
      const desired: Record<string, unknown> = {
        ...inherited,
        ...(profile.azure.taskFieldDefaults ?? {}),
        ...baseDesired,
        ...(act.fields ?? {}),
        "System.Title": title,
        // Descripción con el formato propio de la persona (HTML) si la actividad la trae; el marcador siempre al final.
        "System.Description":
          typeof act.fields?.["System.Description"] === "string"
            ? `${act.fields["System.Description"]}${linkyClientKeyMarker(clientKey)}`
            : descriptionHtml,
      };
      // Tasks: inicio y entrega planeada (Target Date, 17:00) del día, si el proceso tiene los campos y no vienen indicadas.
      // Regla del área: los dos el mismo día; si la actividad trae solo uno, el otro va ese día.
      if (/task|tarea/i.test(typeName)) {
        const has = (ref: string) => meta.fields.some((f) => f.referenceName === ref);
        const start = fieldYmd(desired[START_DATE_REF]);
        const target = fieldYmd(desired[TARGET_DATE_REF]);
        if (has(START_DATE_REF) && has(TARGET_DATE_REF) && start && target && start !== target) {
          summary.push(
            `No se crea Task "${act.title}": ${ruleNote("MISMO_DIA", `el inicio (${start}) y la entrega planeada (${target}) quedarían en días distintos.`, `el mismo día en ${START_DATE_REF} y ${TARGET_DATE_REF}, o quitar uno de los dos de la actividad.`)}`,
          );
          continue;
        }
        if (has(START_DATE_REF) && desired[START_DATE_REF] === undefined) desired[START_DATE_REF] = startDateAt(target ?? plan.date);
        if (has(TARGET_DATE_REF) && desired[TARGET_DATE_REF] === undefined) desired[TARGET_DATE_REF] = targetDateAt(start ?? plan.date);
        const ceco = parent && act.parentHuId != null ? huParentNote({ id: act.parentHuId, title: String(parent.fields["System.Title"] ?? ""), project: profile.azure.project }) : undefined;
        if (ceco) summary.push(`Aviso "${act.title}": ${ceco}`);
      }
      let picked = pickWritableFields(meta, desired);
      const estimateRef = "Microsoft.VSTS.Scheduling.OriginalEstimate";
      if (picked.missingRequired.includes(estimateRef) && act.kind === "done" && hoursActual != null) {
        desired[estimateRef] = Number(hoursActual.toFixed(2));
        summary.push(`"${act.title}": OriginalEstimate obligatorio y sin estimación previa → se usa la hora real (${desired[estimateRef]} h).`);
        picked = pickWritableFields(meta, desired);
      }
      if (picked.missingRequired.length && parent) {
        const inferred = await inferFromSiblings(client, childWorkItemIds(parent), picked.missingRequired);
        if (Object.keys(inferred).length) {
          Object.assign(desired, inferred);
          summary.push(
            `"${act.title}": campos tomados de Tasks hermanas de la HU ${act.parentHuId}: ${Object.entries(inferred)
              .map(([k, v]) => `${k}=${String(v)}`)
              .join(", ")}`,
          );
          picked = pickWritableFields(meta, desired);
        }
      }
      // Campos que el equipo suele llenar en las hermanas del mismo tipo y que aquí quedarían vacíos.
      if (parent) {
        const refs: WorkItem[] = [];
        for (const id of childWorkItemIds(parent).slice(0, 8)) {
          try {
            const wi = await client.getWorkItem(id);
            if (wi.fields["System.WorkItemType"] === undefined || wi.fields["System.WorkItemType"] === typeName) refs.push(wi);
          } catch {
            /* hermana ilegible: se ignora */
          }
        }
        const missingCommon = commonlyFilledButMissing(fieldUsage(meta, refs), picked.applied);
        if (missingCommon.length) {
          summary.push(
            `"${act.title}": sus hermanas (${typeName}) suelen llenar y aquí quedan vacíos: ${missingCommon
              .map((u) => `${u.name} (${u.referenceName}, ${u.filled}/${u.of})`)
              .join(", ")}. Revisa con \`azure fields\` y pregunta a la persona lo que no se pueda saber.`,
          );
        }
      }
      for (const s of picked.skipped) summary.push(`Omitido al crear "${act.title}": ${s}`);
      if (picked.missingRequired.length) {
        summary.push(`Faltan campos requeridos para crear "${act.title}": ${picked.missingRequired.join(", ")}`);
        continue;
      }
      const relations = act.parentHuId
        ? [
            {
              rel: "System.LinkTypes.Hierarchy-Reverse",
              url: `${profile.azure.organizationUrl}/${encodeURIComponent(profile.azure.project)}/_apis/wit/workItems/${act.parentHuId}`,
            },
          ]
        : undefined;
      changes.push({
        op: "create",
        clientKey,
        workItemType: typeName,
        fields: picked.applied,
        relations,
        attachments: attachmentPlans.length ? attachmentPlans : undefined,
        parentHuId: act.parentHuId,
      });
      summary.push(`Crear ${typeName}: ${act.title}${act.parentHuId ? ` (bajo HU ${act.parentHuId})` : ""}`);
    }
  }

  const preview: ApplyPreview = {
    generatedAt: new Date().toISOString(),
    changes,
    humanSummary: summary,
    requiresExplicitApproval: true,
    snapshotHash: "",
  };
  preview.snapshotHash = hashPreviewSnapshot(preview);
  return preview;
}
