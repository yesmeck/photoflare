import type { D1Migration } from "@cloudflare/vitest-plugin";
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      IMPORT_BUCKET: R2Bucket;
      SCANS: R2Bucket;
    }
  }
}
