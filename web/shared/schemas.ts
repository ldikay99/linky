/**
 * Reglas de validación compartidas: el servidor las aplica y la interfaz las usa antes de enviar.
 * Así lo que el frontend permite es exactamente lo que el backend acepta (y con el mismo mensaje).
 */
import { z } from "zod";
import { MSG } from "./messages.js";
import { LIMITS } from "./limits.js";
import { passwordMessage, passwordProblem } from "./password.js";
import { parseIcalAddress } from "../../agent/lib/calendar/ical.js";
import { ASSIGNABLE_ROLES, PERMISSION_MODES } from "./roles.js";

export { LIMITS };

export const ORG_URL_RE = /^https:\/\/(dev\.azure\.com\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}|[A-Za-z0-9][A-Za-z0-9-]{0,63}\.visualstudio\.com)\/?$/;
export const PAT_RE = /^[A-Za-z0-9._~+/=-]{20,400}$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const id = z.uuid({ error: MSG.invalid });
const text = (max: number) => z.string({ error: MSG.required }).trim().min(1, { error: MSG.required }).max(max, { error: MSG.tooLong(max) });
const hhmm = z.string().regex(HHMM_RE, { error: MSG.hhmm });
/** Minutos desde medianoche de una hora HH:MM ya validada. */
export const toMinutes = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
const email = z.string({ error: MSG.emailInvalid }).trim().toLowerCase().max(LIMITS.emailChars, { error: MSG.emailInvalid }).pipe(z.email({ error: MSG.emailInvalid }));
/** Contraseña nueva: la política completa (la regla de no usar el correo o el nombre la aplica el servidor con la cuenta). */
const newPassword = z.string({ error: MSG.required }).superRefine((v, ctx) => {
  const p = passwordProblem(v);
  if (p) ctx.addIssue({ code: "custom", message: passwordMessage(p) });
});
/** Contraseña que se compara (inicio de sesión, contraseña actual): sin política, con tope para no gastar de más. */
const anyPassword = z.string({ error: MSG.required }).min(1, { error: MSG.required }).max(LIMITS.passwordInputChars, { error: MSG.passwordLong });
/** Misma validación que el núcleo antes de leer la dirección (solo la secreta de Google Calendar). */
const isIcalAddress = (v: string) => {
  try {
    parseIcalAddress(v);
    return true;
  } catch {
    return false;
  }
};
const role = z.enum(ASSIGNABLE_ROLES, { error: MSG.invalid });
/** Etiqueta de Azure de un líder (System.Tags): sin «;», que separa etiquetas. Vacía = sin etiqueta. */
const teamTag = z
  .string({ error: MSG.invalid })
  .trim()
  .max(LIMITS.teamTagChars, { error: MSG.tooLong(LIMITS.teamTagChars) })
  .refine((v) => !v.includes(";"), { error: MSG.teamTag })
  .transform((v) => v || null);
/** Cuenta de Azure de una persona (correo o usuario), si no es la de Linky. Vacía = la de Linky. */
const azureAccount = z
  .string({ error: MSG.invalid })
  .trim()
  .max(200, { error: MSG.tooLong(200) })
  .refine((v) => !/[;<>]/.test(v), { error: MSG.invalid })
  .transform((v) => v || null);
const workItem = z.coerce.number({ error: MSG.invalid }).int({ error: MSG.invalid }).positive({ error: MSG.invalid }).max(2_147_483_647, { error: MSG.invalid });
const azurePlace = { org: z.string().trim().regex(ORG_URL_RE, { error: MSG.orgUrl }).optional(), proyecto: z.string().trim().min(1).max(200, { error: MSG.tooLong(200) }).optional() };
const span = z.object({ start: hhmm, end: hhmm }).refine((s) => toMinutes(s.end) > toMinutes(s.start), { error: MSG.range, path: ["end"] });

const isTimeZone = (v: string) => {
  try {
    return Boolean(new Intl.DateTimeFormat("es", { timeZone: v }));
  } catch {
    return false;
  }
};

export const Schemas = {
  id,

  chat: z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("message"),
        conversationId: id.optional(),
        text: z.string().max(LIMITS.messageChars, { error: MSG.messageTooLong }),
        attachmentIds: z.array(id).max(LIMITS.attachments, { error: MSG.tooManyAttachments }).default([]),
      })
      .refine((b) => b.text.trim().length > 0 || b.attachmentIds.length > 0, { error: MSG.emptyMessage }),
    z.object({ kind: z.literal("approval"), conversationId: id, approvalId: id, approve: z.boolean() }),
  ]),

  /** Una foto de evidencia en la tarjeta de permiso de una Task: pasarla a otra (`to`: id de su permiso), quitarla (null) o agregarla a esta. */
  evidenceEdit: z.object({ attachmentId: id, to: id.nullable() }),

  rename: z.object({ title: z.string().trim().min(1, { error: MSG.titleEmpty }).max(LIMITS.titleChars, { error: MSG.titleTooLong }) }),

  azureConnect: z.object({
    organizationUrl: z.string().trim().regex(ORG_URL_RE, { error: MSG.orgUrl }),
    pat: z.string().trim().regex(PAT_RE, { error: MSG.pat }),
    primary: z.boolean().default(false),
  }),

  azureDisconnect: z.object({ organizationUrl: z.string().trim().regex(ORG_URL_RE, { error: MSG.orgUrl }) }),

  riporSession: z.object({
    session: z.string({ error: MSG.riporSession }).trim().min(20, { error: MSG.riporSession }).max(LIMITS.riporSessionChars, { error: MSG.tooLong(LIMITS.riporSessionChars) }),
  }),

  calendarIcal: z.object({
    address: z.string({ error: MSG.icalUrl }).trim().max(LIMITS.icalChars, { error: MSG.icalUrl }).refine(isIcalAddress, { error: MSG.icalUrl }),
  }),

  googleFinish: z.object({ code: z.string().min(10, { error: MSG.invalid }).max(2048, { error: MSG.invalid }), state: z.string().regex(/^[\w-]{43}$/, { error: MSG.invalid }) }),
  connectorId: z.enum(["azure", "google", "ripor", "chat", "dev", "github"], { error: MSG.notFound }),

  /** Dirección de GitHub Enterprise; vacía: github.com. */
  githubUrl: z.string().trim().max(LIMITS.pathChars).refine((v) => !v || /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(v), { error: MSG.githubUrl }).optional(),
  githubToken: z.object({
    token: z.string().trim().min(20, { error: MSG.githubToken }).max(400, { error: MSG.githubToken }).regex(/^[A-Za-z0-9_]+$/, { error: MSG.githubToken }),
    url: z.string().trim().max(LIMITS.pathChars).refine((v) => !v || /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(v), { error: MSG.githubUrl }).optional(),
  }),
  githubDevice: z.object({ url: z.string().trim().max(LIMITS.pathChars).refine((v) => !v || /^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(v), { error: MSG.githubUrl }).optional() }),
  githubAccount: z.object({ login: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/, { error: MSG.invalid }), host: z.string().trim().min(1).max(200).regex(/^[a-z0-9.:-]+$/i, { error: MSG.invalid }) }),
  githubEmail: z.object({
    login: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/, { error: MSG.invalid }),
    host: z.string().trim().min(1).max(200).regex(/^[a-z0-9.:-]+$/i, { error: MSG.invalid }),
    add: z.email({ error: MSG.emailInvalid }).max(LIMITS.emailChars).optional(),
    remove: z.string().trim().max(LIMITS.emailChars).optional(),
  }),

  loginTarget: z.enum(["google", "ripor", "chat"], { error: MSG.notFound }),
  loginAction: z.enum(["login", "logout"], { error: MSG.notFound }),

  devAdd: z.object({ repo: text(LIMITS.pathChars) }),
  devRemove: z.object({ repo: text(LIMITS.pathChars) }),
  /** Repos que no cuentan como evidencia: uno a la vez (marcar o volver a usar), o todo vuelve a contar. */
  devEvidence: z.union([z.object({ exclude: text(LIMITS.pathChars) }), z.object({ include: text(LIMITS.pathChars) }), z.object({ all: z.literal(true) })]),

  meeting: z.object({ title: text(300), action: z.enum(["confirm", "ignore"]) }),

  login: z.object({ email, password: anyPassword }),
  changePassword: z.object({ current: anyPassword, next: newPassword }),
  /** El admin crea la cuenta con una contraseña inicial que la persona cambia al entrar. */
  newUser: z
    .object({
      name: text(LIMITS.nameChars),
      email,
      role,
      password: newPassword,
      leaderId: id.nullable().default(null),
      teamTag: teamTag.nullable().default(null),
    })
    .superRefine((v, ctx) => {
      // El largo mínimo depende del rol que va a tener.
      const p = passwordProblem(v.password, { role: v.role });
      if (p === "corta") ctx.addIssue({ code: "custom", path: ["password"], message: passwordMessage(p, v.role) });
    }),
  patchUser: z
    .object({
      name: text(LIMITS.nameChars).optional(),
      email: email.optional(),
      role: role.optional(),
      disabled: z.boolean().optional(),
      leaderId: id.nullable().optional(),
      teamTag: teamTag.nullable().optional(),
      azureAccount: azureAccount.nullable().optional(),
    })
    .refine((p) => Object.values(p).some((v) => v !== undefined), { error: MSG.invalid }),
  /** Contraseña nueva que pone el admin (la persona la cambia al entrar). */
  resetPassword: z.object({ password: newPassword }),

  permissionMode: z.object({ mode: z.enum(PERMISSION_MODES, { error: MSG.invalid }) }),

  reminderSettings: z
    .object({ enabled: z.boolean({ error: MSG.invalid }).optional(), hour: hhmm.optional() })
    .refine((p) => p.enabled !== undefined || p.hour !== undefined, { error: MSG.invalid }),

  day: z.string().regex(/^20\d{2}-\d{2}-\d{2}$/, { error: MSG.invalid }),

  /** Informe de horas: sprint por nombre o ruta (opcional) y `force=1` para leer de nuevo sin usar lo guardado. */
  hoursQuery: z.object({ sprint: z.string().trim().min(1).max(120, { error: MSG.tooLong(120) }).optional(), force: z.literal("1").optional() }),

  azureBoard: z.object({ sprint: z.string().trim().min(1).max(200, { error: MSG.tooLong(200) }).optional(), ...azurePlace }),
  azureItem: z.object({ id: workItem }),
  azurePlace: z.object(azurePlace),
  /** «Puedo crear HU» en un proyecto (sin proyecto: el de su perfil); `quitar` lo desactiva. */
  huPermission: z.object({ ...azurePlace, quitar: z.boolean().optional() }),
  /** Acciones sobre Azure (ver agent/lib/azure/manage.ts): el núcleo valida cada una y dice qué falta. */
  azureChanges: z.object({ acciones: z.array(z.looseObject({ accion: z.string().min(1).max(40) })).min(1, { error: MSG.invalid }).max(50, { error: MSG.invalid }), ...azurePlace }),
  azureApply: z.object({ snapshot: z.string().regex(/^[0-9a-f]{16,128}$/, { error: MSG.invalid }) }),
  request: z.object({ texto: text(LIMITS.requestChars), items: z.array(workItem).max(20, { error: MSG.invalid }).default([]), para: z.string().trim().max(200).optional() }),
  requestId: z.object({ id }),
  settleRequest: z.object({ estado: z.enum(["hecha", "rechazada", "retirada"], { error: MSG.invalid }), respuesta: z.string().trim().max(LIMITS.requestChars, { error: MSG.tooLong(LIMITS.requestChars) }).optional() }),

  meetingsQuery: z.object({ date: z.string().regex(/^20\d{2}-\d{2}-\d{2}$/, { error: MSG.invalid }).optional(), weeks: z.coerce.number().int().min(1).max(8).optional() }),
  riporSetup: z.object({ project: text(200), task: text(200), transport: text(120) }),
  /** Respuestas de la configuración inicial a medias: solo lo que la persona ya confirmó. */
  onboardingDraft: z.object({
    project: z.string().trim().max(200).optional(),
    tag: z.string().trim().max(120).optional(),
    occupation: z.string().trim().max(300).optional(),
    context: z.string().trim().max(1200).optional(),
    leads: z.boolean().optional(),
    schedule: z.object({ mondayToThursday: span, friday: span, lunchStart: hhmm, lunchEnd: hhmm }).optional(),
    /** Preguntas que respondió o dejó para después (reuniones, chat, repositorios… y el perfil, que se completa luego). */
    skipped: z.array(z.enum(["google", "ripor", "chat", "meetings", "dev", "profile"])).max(6).optional(),
  }),

  profile: z
    .object({
      organizationUrl: z.string().trim().regex(ORG_URL_RE, { error: MSG.orgUrl }),
      project: text(200),
      occupation: text(300),
      projectContext: text(1200),
      assignedDisplayName: text(200),
      responsibleTag: z.string().trim().max(120, { error: MSG.tooLong(120) }).optional(),
      mondayToThursday: span,
      friday: span,
      lunchStart: hhmm,
      lunchEnd: hhmm,
      /** Zona horaria del navegador de la persona. */
      timeZone: z.string().max(60).refine(isTimeZone, { error: MSG.invalid }).optional(),
      huCreation: z.enum(["user_or_ai_with_approval", "leader_or_third_party_only"]),
      taskClose: z.enum(["same_user", "leader_or_third_party", "ask_each_time"]),
      huClose: z.enum(["same_user", "leader_or_third_party", "ask_each_time"]),
    })
    .refine((p) => toMinutes(p.lunchEnd) > toMinutes(p.lunchStart), { error: MSG.range, path: ["lunchEnd"] }),
};

/**
 * ¿Parece un secreto? Tokens largos sin espacios, llaves privadas o "clave: valor". La memoria nunca los guarda.
 */
export function looksSecret(text: string): boolean {
  // Cadena larga mezclando letras y números (tokens, PAT, cookies); las URL y palabras normales no califican.
  const tokenLike = (text.match(/[A-Za-z0-9_\-+=]{32,}/g) ?? []).some((t) => /[0-9]/.test(t) && /[A-Za-z]/.test(t));
  return (
    tokenLike ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) ||
    /\b(contraseña|password|passwd|clave|token|secret|secreto|api[_ -]?key|pat)\s*[:=]\s*\S{6,}/i.test(text) ||
    /\b(sk|pk|ghp|gho|xox[abp])[-_][A-Za-z0-9]{10,}/.test(text)
  );
}

export const memorySchema = z.object({
  text: z
    .string()
    .trim()
    .min(3, { error: MSG.memoryEmpty })
    .max(LIMITS.memoryChars, { error: MSG.memoryTooLong })
    .refine((t) => !looksSecret(t), { error: MSG.memorySecret }),
});

/** Primer error de una validación como { campo: mensaje } para mostrar junto a cada campo. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of error.issues) {
    const key = i.path.join(".") || "_";
    if (!out[key]) out[key] = i.message;
  }
  return out;
}

export function firstError(error: z.ZodError): string {
  return error.issues[0]?.message ?? MSG.invalid;
}

export function extOf(name: string): string {
  return /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? "";
}
