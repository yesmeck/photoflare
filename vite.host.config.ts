import { defineConfig } from "vite";

/**
 * The browser half of the app, each file self-contained: `nsh` ships host.js as it is, and host.js loads heic.js,
 * which is large, only for people who pick a HEIC file, and password.js only for people who use a password.
 */
export default defineConfig(({ mode }) => ({
  publicDir: false,
  define: { global: "globalThis" },
  build: {
    target: "es2023", outDir: "app/web", emptyOutDir: false, chunkSizeWarningLimit: 4000,
    lib: { entry: `app/web/${mode}.ts`, formats: ["es"], fileName: () => `${mode}.js` },
  },
}));
