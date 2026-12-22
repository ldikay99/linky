/** Tema de la interfaz, elegido por la persona en el menú de su cuenta. Se guarda en este navegador (public/theme.js lo aplica al abrir). */
export const THEMES = [
  { id: "linky", label: "Grafito", color: "#202025" },
  { id: "linktic", label: "LinkTIC", color: "#001d33" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

export const THEME_KEY = "linky.tema";

export const currentTheme = (): ThemeId => (document.documentElement.getAttribute("data-theme") === "linktic" ? "linktic" : "linky");

export function setTheme(id: ThemeId) {
  const theme = THEMES.find((t) => t.id === id)!;
  document.documentElement.setAttribute("data-theme", theme.id);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.color);
  try {
    localStorage.setItem(THEME_KEY, theme.id);
  } catch {
    // Sin almacenamiento, el tema dura lo que dure la pestaña.
  }
}
