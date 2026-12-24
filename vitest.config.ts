import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => ({
  test: { include: ["test/**/*.test.ts"] },
  plugins: [
    cloudflareTest({
      remoteBindings: false, // Never the real, billed AI.
      wrangler: { configPath: "./wrangler.base.jsonc" }, // The same for everyone, whatever their settings are.
      miniflare: {
        // Installs only have the first one until someone sets up importing.
        r2Buckets: { BUCKET: "photos", IMPORT_BUCKET: "import-source", SCANS: "scans" },
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
}));
