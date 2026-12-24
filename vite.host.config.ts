import { defineConfig } from "vite";

/** The app's browser half, as the one self-contained module `nsh` ships beside it. */
export default defineConfig({
  publicDir: false,
  build: {
    target: "es2023", outDir: "app/web", emptyOutDir: false, chunkSizeWarningLimit: 4000,
    lib: { entry: "app/web/host.ts", formats: ["es"], fileName: () => "host.js" },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
