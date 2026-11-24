/** HTML de los campos de Azure (descripción, historial): escape al escribir y texto plano al leer. */

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Texto legible de un HTML de Azure: sin etiquetas ni comentarios, entidades básicas resueltas, imágenes por su alt. */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--.*?-->/gs, "")
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "[imagen $1]")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
