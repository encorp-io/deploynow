import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "prisma/config";

// Prisma 7 no longer reads .env by itself. Load it for local `prisma` commands; the
// Docker image and CI set DATABASE_URL in the environment.
const envFile = path.join(import.meta.dirname, ".env");
if (!process.env.DATABASE_URL && fs.existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "node --experimental-strip-types --no-warnings prisma/seed.ts",
  },
  // `prisma generate` (npm install's postinstall) runs without a database, so the URL may be unset there.
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
