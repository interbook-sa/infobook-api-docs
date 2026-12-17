import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  // Rutas relativas: GitHub Pages sirve el sitio bajo /<repositorio>/.
  base: './',
  build: {
    rollupOptions: {
      input: {
        // El panel no entra en el sitio de GitHub Pages. `npm run dev` sigue sirviendo admin.html.
        main: path.resolve(root, 'index.html')
      }
    }
  },
  server: {
    port: 4173,
    strictPort: true
  },
  preview: {
    port: 4173,
    strictPort: true
  }
});
