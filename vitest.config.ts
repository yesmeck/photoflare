import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => ({
  test: { include: ["test/**/*.test.ts"] },
  plugins: [
    cloudflareTest({
      remoteBindings: false, // Never the real, billed AI.
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Installs have no such bucket until someone sets one up.
        r2Buckets: { BUCKET: "photos", IMPORT_BUCKET: "import-source" },
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
}));
