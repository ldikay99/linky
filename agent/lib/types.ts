import type { PatLifecycleProfile } from "./security/patLifecycle.js";
export type { PatLifecycleProfile };

/** Tipos compartidos del núcleo Linky (sin secretos). */
export type WorkItemKind = "User Story" | "Task" | "Bug" | string;

export type HuCreationPolicy =
  | "user_or_ai_with_approval"
  | "leader_or_third_party_only";

export type ClosePolicy =
  | "same_user"
  | "leader_or_third_party"
  | "ask_each_time";

export type WorkdayHours = {
  /** HH:mm */
  start: string;
  end: string;
};

export type ScheduleProfile = {
  timezone: string; // IANA; tipicamente America/Bogota
  mondayToThursday: WorkdayHours;
  friday: WorkdayHours;
  lunchMinutes: number;
  lunchStart?: string;
  lunchEnd?: string;
  holidays: string[];
  absences: string[];
};

/** Contexto para redactar/refinar HU y Tasks (sin secretos). */
export type WorkContextProfile = {
  /** A qué se dedica la persona (ocupación/rol); solo si ella lo dijo. */
  occupation?: string;
  /** De qué trata su trabajo: con las palabras de Azure o las de la persona. */
  projectContext?: string;
  /** Convención opcional de títulos (plantilla). */
  titleConvention?: string;
};

/**
 * Identidad asignada vs responsable (separados).
 * Tags ≠ menciones ≠ Assigned To.
 */
export type ResponsibilityProfile = {
  /** Cómo se le habla a la persona. No es una identidad: a nombre de quién va un work item sale de `azure.identity`. */
  assignedDisplayName?: string;
  /** Responsable (p. ej. líder): System.Tags y/o mención en Description — NO mezclar con AssignedTo. */
  responsibleDisplayName?: string;
  responsibleTag?: string;
  responsibleMention?: string;
};

export type EstimatePolicy = {
  /**
   * Margen "un poco más" solo sobre estimación a futuro, con referencia real confirmada.
   * Nunca altera CompletedWork retrospectivo.
   */
  planningMarginPercent: number; // p.ej. 10
  /** Requiere que el usuario apruebe aplicar el margen. */
  requireMarginApproval: true;
};

export type EvidencePolicy = {
  allowLinks: boolean;
  allowImages: boolean;
  maxImageBytes: number;
  allowedImageMime: string[];
  /** Videos como adjunto. Un perfil guardado antes de que existieran no los trae: valen los de `videoPolicy`. */
  allowVideos?: boolean;
  maxVideoBytes?: number;
  /** Documentos (Word, Excel, PowerPoint, PDF, OpenDocument, CSV) como adjunto. Sin el campo, valen los de `documentPolicy`. */
  allowDocuments?: boolean;
  maxDocumentBytes?: number;
  requireAccessNote: boolean;
};

export type DescriptionStyle = {
  planningTense: "future";
  executionTense: "past";
  maxChars: number;
  requireShortDirect: true;
};

export type AzureIdentity = { id: string; uniqueName?: string; displayName: string };

export type AzureConnectionProfile = {
  organizationUrl: string;
  /** El de su actividad en Azure o el que eligió la persona; sin valor mientras Azure no lo diga (ver profile/auto.ts). */
  project?: string;
  team?: string;
  /** Dueña del token según Azure (connectionData). Solo la escribe quien la lee de Azure: lo que edita la persona no llega aquí. */
  identity?: AzureIdentity;
  defaultTags: string[];
  /**
   * Valores por defecto para campos obligatorios del proceso al crear Tasks
   * (p. ej. Microsoft.VSTS.Common.Activity, Custom.SubActividad). Si faltan, se infieren de Tasks hermanas.
   */
  taskFieldDefaults?: Record<string, unknown>;
};

export type PermissionProbeResult = {
  canRead: boolean;
  canCreateWorkItems: boolean;
  canUpdateWorkItems: boolean;
  canChangeState: boolean;
  notes: string[];
};

export type FieldMeta = {
  referenceName: string;
  name: string;
  type: string;
  required: boolean;
  readOnly: boolean;
  allowedValues?: string[];
  /** Valor por defecto del proceso (Azure lo asigna si no se envía). */
  defaultValue?: unknown;
};

export type StateMeta = {
  name: string;
  category?: string;
};

export type ProcessMeta = {
  workItemType: string;
  fields: FieldMeta[];
  states: StateMeta[];
  transitions: Array<{ from: string; to: string }>;
};

/** Lo que la persona puede poner a mano en su perfil (`profile --set`). */
export type ProfileField = "proyecto" | "nombre" | "etiqueta" | "ocupacion" | "contexto" | "horario" | "creaHu";

/** Se arma solo desde Azure (ver profile/auto.ts); lo que no se sabe queda sin valor. */
export type LinkyProfile = {
  version: 1;
  createdAt: string;
  updatedAt: string;
  azure: AzureConnectionProfile;
  responsibility: ResponsibilityProfile;
  workContext: WorkContextProfile;
  /** Solo si la persona lo dijo; sin valor deciden su rol, «Puedo crear HU» y Azure (ver azure/scope.ts). */
  huCreation?: HuCreationPolicy;
  /** Quién refina HU (puede coincidir con creación). */
  huRefine?: HuCreationPolicy;
  taskDelivery: ClosePolicy;
  taskClose: ClosePolicy;
  huClose: ClosePolicy;
  /**
   * Cierre (Closed/Completed/Cerrado) NUNCA por defecto.
   * Requiere intención explícita del usuario + aprobación separada de close.
   */
  closeRequiresExplicitUserIntent: true;
  schedule: ScheduleProfile;
  estimate: EstimatePolicy;
  evidence: EvidencePolicy;
  description: DescriptionStyle;
  processCache?: Record<string, ProcessMeta>;
  messaging: {
    mode: "draft_only" | "adapter_user_channel";
    sendStartOfDay: boolean;
    sendEndOfDay: boolean;
    schedulingEnabled: false;
  };
  /** De perfiles anteriores: hoy el vencimiento va con cada organización (azure-orgs.json). */
  patLifecycle?: PatLifecycleProfile;
  /** Lo que puso la persona: Linky no lo cambia. Sin la lista (perfil anterior), todo lo guardado es suyo. */
  manual?: ProfileField[];
  /** Última vez que se miró en Azure lo que faltaba. */
  deducedAt?: string;
  /** Lo que es de cada organización (proyecto, identidad, etiqueta), por si vuelve a ser la principal. */
  otherOrgs?: Record<string, { azure: AzureConnectionProfile; responsibility: ResponsibilityProfile; manual: ProfileField[] }>;
};

export type DayActivity = {
  id: string;
  kind: "planned" | "done";
  title: string;
  shortDescription: string;
  workItemId?: number;
  parentHuId?: number;
  workItemType: WorkItemKind;
  /** Minutos REALES dedicados (CompletedWork); no inventar. */
  minutesSpent?: number;
  /** Minutos de ESTIMACIÓN (OriginalEstimate); separado de reales. */
  minutesEstimate?: number;
  /** Usuario aprobó aplicar margen de planning a esta estimación. */
  estimateMarginApproved?: boolean;
  evidenceLinks: string[];
  evidenceImages: string[];
  meetingOrCallLinks: string[];
  notes?: string;
  expectedRev?: number;
  /** Solo cambiar el estado de un item existente (sin reescribir campos ni comentar). */
  stateOnly?: boolean;
  /** Valores explícitos de campos del proceso para esta actividad (ganan sobre defaults e inferencia). */
  fields?: Record<string, unknown>;
  /** Ventana HH:mm–HH:mm dentro de la jornada (opcional para cobertura). */
  timeRange?: { start: string; end: string };
};

export type DayPlan = {
  date: string;
  activities: DayActivity[];
  missingQuestions: string[];
  warnings: string[];
  coverage?: {
    requiredMinutes: number;
    coveredMinutes: number;
    gaps: Array<{ start: string; end: string; minutes: number }>;
    overlaps: Array<{ a: string; b: string }>;
  };
};

export type AttachmentPlan = {
  localPath: string;
  fileName: string;
  contentType: string;
  byteLength: number;
};

export type PlannedChange =
  | {
      op: "create";
      clientKey: string;
      workItemType: WorkItemKind;
      fields: Record<string, unknown>;
      relations?: Array<{ rel: string; url: string }>;
      attachments?: AttachmentPlan[];
      parentHuId?: number;
    }
  | {
      op: "update";
      workItemId: number;
      clientKey: string;
      fields: Record<string, unknown>;
      comment?: string;
      relations?: Array<{ rel: string; url: string }>;
      attachments?: AttachmentPlan[];
      expectedRev?: number;
    }
  | {
      op: "transition";
      workItemId: number;
      clientKey: string;
      fromState?: string;
      toState: string;
      comment?: string;
      intent?: "entregado" | "cerrado" | "en_curso" | "planeado";
      workItemTypeHint?: string;
      expectedRev?: number;
    };

export type ApplyPreview = {
  generatedAt: string;
  changes: PlannedChange[];
  humanSummary: string[];
  requiresExplicitApproval: true;
  snapshotHash: string;
};

export type ApplyResult = {
  applied: Array<{ clientKey: string; workItemId: number; action: string }>;
  skippedIdempotent: string[];
  blocked: Array<{ clientKey: string; reason: string }>;
  errors: Array<{ clientKey: string; message: string }>;
  needsReconcile: string[];
  /** Azure negó crear una HU en ese proyecto: se quita «Puedo crear HU» ahí (ver azure/huPermission.ts). */
  permisoHuRetirado?: { organizacion: string; proyecto: string };
  mensaje?: string;
};
