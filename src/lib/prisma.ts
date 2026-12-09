import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

// Prisma 7 reaches SQLite through the better-sqlite3 driver adapter. Dates stay in Unix
// milliseconds, as Prisma 5 wrote them, so existing databases keep comparing dates correctly.
// prisma/client.cjs builds the same client for the plain-Node scripts.
function createPrismaClient(): PrismaClient {
  const url = process.env.DATABASE_URL || "file:/data/deployer.db";
  return new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }, { timestampFormat: "unixepoch-ms" }) });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
