/** Los textos de ejemplo que traía el paso: exigían datos que nadie necesita para empezar. Guardados tal cual, no cuentan. */
const OLD_EXAMPLE = /^Para crear la (HU|Task), la solicitud debe decir/;
/** Lo que el líder escribió de verdad; vacío si dejó el ejemplo. */
export const ownCriteria = (text: string) => (OLD_EXAMPLE.test(text.trim()) ? "" : text.trim());
