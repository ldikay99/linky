import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Recursos de pdf.js (fuentes estándar, cmaps y decodificadores wasm) servidos desde el mismo origen. */
function pdfjsAssets(): Plugin {
  const src = path.join(HERE, "node_modules", "pdfjs-dist");
  const dest = path.join(HERE, "client", "public", "pdfjs");
  return {
    name: "linky-pdfjs-assets",
    async buildStart() {
      for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
        const from = path.join(src, dir);
        if (!existsSync(from)) continue;
        // Dos compilaciones a la vez (las pruebas de interfaz en paralelo) copian lo mismo a la misma carpeta; en
        // Windows, si la otra tiene un archivo abierto, se reintenta en vez de fallar.
        for (let intento = 1; ; intento++) {
          try {
            mkdirSync(path.join(dest, dir), { recursive: true });
            cpSync(from, path.join(dest, dir), { recursive: true });
            break;
          } catch (e) {
            if (intento >= 8) throw e;
            await new Promise((r) => setTimeout(r, 250 * intento));
          }
        }
      }
    },
  };
}

export default defineConfig({
  root: path.join(HERE, "client"),
  publicDir: path.join(HERE, "client", "public"),
  plugins: [react(), pdfjsAssets()],
  build: {
    outDir: path.join(HERE, "dist"),
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    // Nada incrustado como data: (fuentes, imágenes): todo se sirve como archivo y la CSP queda estricta.
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4096,
    // El aviso de tiempos de plugins depende de la carga del equipo (vaciar dist, copiar pdf.js), no del código.
    rolldownOptions: {
      checks: { bundlerTimings: false },
      // La biblioteca del lienzo trae «use no memo» (del compilador de React) arriba de un módulo: no aplica al empaquetar.
      onLog(level, log, handler) {
        if (log.code === "MODULE_LEVEL_DIRECTIVE" && /react-compiler-runtime/.test(log.id ?? log.message)) return;
        handler(level, log);
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:4780", changeOrigin: false } },
  },
});
