/** Identificador común de un evento de Google Calendar, venga de donde venga: con él se reconoce la misma reunión en dos cuentas. */
const BASE32HEX = "0123456789abcdefghijklmnopqrstuv";

/** Un evento importado (de Outlook, por ejemplo) lleva en Google su UID original en base32hex después de «_». */
function importedUid(id: string): string | null {
  let bits = 0, value = 0, out = "";
  for (const c of id.slice(1)) {
    const v = BASE32HEX.indexOf(c);
    if (v < 0) return null;
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      const code = (value >> bits) & 0xff;
      if (code < 0x20 || code > 0x7e) return null;
      out += String.fromCharCode(code);
    }
  }
  return out.length >= 8 ? out : null;
}

/**
 * El mismo identificador venga de donde venga: el UID de la exportación o del iCal (`abc@google.com`), el id de la API y del puente
 * (`abc`, con la fecha de la ocurrencia si se repite) o el de un evento importado. El UID de Outlook y Teams no lleva «@»: se completa
 * igual cuando llega tal cual (iCal, API) que cuando sale del id importado (puente, vista del día).
 */
export function eventUid(id: string): string {
  const base = id.replace(/_\d{8}(T\d{6}Z)?$/, "");
  const uid = (!base.includes("@") && base.startsWith("_") ? importedUid(base) : null) ?? base;
  return (uid.includes("@") ? uid : `${uid}@google.com`).toLowerCase();
}

/** Id del evento en la vista del día: base64 de «id correo». */
export function chipUid(raw: string): string | undefined {
  if (!/^[A-Za-z0-9+/_-]{8,}={0,2}$/.test(raw)) return undefined;
  const [id, owner] = Buffer.from(raw, "base64").toString("latin1").split(" ");
  return owner && /^[\w@.+-]{5,}$/.test(id) ? eventUid(id) : undefined;
}
