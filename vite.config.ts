import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { target: "es2023", chunkSizeWarningLimit: 4000 },
  server: { proxy: { "/api": "http://localhost:8790", "/media": "http://localhost:8790" } },
});
