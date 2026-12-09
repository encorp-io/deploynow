/**
 * Prisma client for DeployNow's plain-Node scripts (migrate.cjs, the first-start seed in
 * docker-entrypoint.sh, prisma/seed.ts). The app builds the same client in src/lib/prisma.ts.
 *
 * Prisma 7 talks to SQLite through a driver adapter (better-sqlite3). Dates are stored as
 * Unix milliseconds, the way Prisma 5 stored them, so databases from earlier DeployNow
 * versions keep sorting and filtering by date correctly.
 */
const fs = require("fs");
const path = require("path");
const { PrismaClient } = require("@prisma/client");
const { PrismaBetterSqlite3 } = require("@prisma/adapter-better-sqlite3");

// Prisma 5's client read .env by itself, and local `npm run db:migrate` / `npm run build`
// rely on that. The Docker image has no .env and sets DATABASE_URL in the environment.
const ENV_FILE = path.join(__dirname, "..", ".env");
if (!process.env.DATABASE_URL && fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

function createPrismaClient(url = process.env.DATABASE_URL) {
  if (!url) throw new Error("DATABASE_URL is not set");
  return new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }, { timestampFormat: "unixepoch-ms" }) });
}

module.exports = { createPrismaClient };
