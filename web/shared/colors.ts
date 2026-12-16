/**
 * Colores de los documentos: por código (#RRGGBB) o por nombre en español o inglés, y lo que hace falta para que el texto se
 * lea encima (contraste). No depende de nada del servidor ni del navegador.
 */

/** Nombres que se reconocen, sin tildes. Tonos sobrios: el nombre pide el color, no el más chillón. */
const NAMES: Record<string, string> = {
  rojo: "C0392B", red: "C0392B",
  vino: "7B2D3B", vinotinto: "7B2D3B", burgundy: "7B2D3B", maroon: "7B2D3B",
  naranja: "D9822B", orange: "D9822B",
  amarillo: "E0B020", yellow: "E0B020",
  dorado: "B8860B", gold: "B8860B", mostaza: "C9971C", mustard: "C9971C",
  verde: "2E8B57", green: "2E8B57",
  "verde claro": "7CC08A", "light green": "7CC08A", "verde oscuro": "1F5E3B", "dark green": "1F5E3B",
  lima: "8DB600", lime: "8DB600", oliva: "6B7A2B", olive: "6B7A2B", menta: "66C2A5", mint: "66C2A5",
  turquesa: "2FA8A0", turquoise: "2FA8A0", teal: "1F7A7A",
  cian: "3FA7C9", cyan: "3FA7C9", celeste: "6FB7E0", "azul claro": "6FA8DC", "light blue": "6FA8DC",
  azul: "1F5FA8", blue: "1F5FA8", "azul oscuro": "1F3A5F", "dark blue": "1F3A5F", "azul marino": "14284B", navy: "14284B",
  morado: "7D4FA8", violeta: "7D4FA8", purpura: "7D4FA8", purple: "7D4FA8", violet: "7D4FA8", lila: "B39DDB", lilac: "B39DDB",
  rosado: "D6729A", rosa: "D6729A", pink: "D6729A", fucsia: "C2186B", magenta: "C2186B",
  cafe: "8B5E3C", marron: "8B5E3C", brown: "8B5E3C", beige: "D8C3A5", crema: "EFE6D0", cream: "EFE6D0",
  gris: "8A939E", gray: "8A939E", grey: "8A939E",
  "gris claro": "C3C9D1", "light gray": "C3C9D1", "light grey": "C3C9D1", "gris oscuro": "4A5360", "dark gray": "4A5360", "dark grey": "4A5360",
  plata: "B4BAC2", silver: "B4BAC2",
  negro: "1B2430", black: "1B2430", blanco: "FFFFFF", white: "FFFFFF",
};

/** El color como RRGGBB, o null si no se reconoce. */
export function parseColor(raw: string): string | null {
  const s = raw.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (hex) return (hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1]).toUpperCase();
  return NAMES[s.replace(/[_-]/g, " ").replace(/\s+/g, " ")] ?? null;
}

const rgb = (c: string) => [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (v: number[]) => v.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0")).join("").toUpperCase();

/** Mezcla `a` con `b`: t = 0 deja `a`, t = 1 deja `b`. */
export const mix = (a: string, b: string, t: number) => toHex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));

export function luminance(c: string): number {
  const [r, g, b] = rgb(c).map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/** Tinta que se lee sobre un fondo: blanca u oscura, la que más contraste da. */
export const inkOn = (bg: string, dark = "1B2430") => (contrast(bg, "FFFFFF") >= contrast(bg, dark) ? "FFFFFF" : dark);

/** El mismo tono, oscurecido lo justo para leerse como texto sobre `bg` (4,5:1). */
export function readable(c: string, bg = "FFFFFF", min = 4.5): string {
  const toward = luminance(bg) > 0.4 ? "000000" : "FFFFFF";
  for (let t = 0; t < 1; t += 0.08) {
    const k = mix(c, toward, t);
    if (contrast(k, bg) >= min) return k;
  }
  return toward;
}

export const PALETTES = {
  sobria: ["1F5FA8", "D9822B", "2E9E83", "8E5BB5", "C2445B", "6B7280", "B8A21E", "3FA7C9", "7A9A2E", "A0527C"],
  grises: ["4A5360", "A9B1BB", "6F7985", "C9CED5", "2B323C", "8A939E"],
  azules: ["1F3A5F", "6FA8DC", "1F5FA8", "A9C9E8", "3F7FBF", "14284B"],
  verdes: ["1F5E3B", "7CC08A", "2E8B57", "B5DCC0", "4FA36C", "123D26"],
  calidos: ["B5482E", "E0A030", "D9822B", "8B5E3C", "C2445B", "E8C27A"],
  pastel: ["8FB3DC", "F0B98A", "9BD0BF", "C6AEDD", "E3A0AE", "B9C0C9", "DDD08A", "A3D3E4"],
  viva: ["0B72E7", "FF8A00", "00A878", "8E3BE0", "E8274B", "00B4D8", "F2C200", "5B6CFF"],
} as const;
export type PaletteName = keyof typeof PALETTES;
export const PALETTE_NAMES = Object.keys(PALETTES) as PaletteName[];
