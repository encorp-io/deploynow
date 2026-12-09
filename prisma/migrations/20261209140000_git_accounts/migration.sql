-- Git accounts for private repositories, separate from registry logins
CREATE TABLE "GitAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "username" TEXT NOT NULL DEFAULT 'x-access-token',
    "token" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL DEFAULT 'shared',
    "userId" TEXT,
    "projectId" TEXT,
    "createdBy" TEXT NOT NULL DEFAULT '',
    "lastTestAt" DATETIME,
    "lastTestOk" BOOLEAN,
    "lastTestMessage" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "GitAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GitAccount_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitAccount_host_idx" ON "GitAccount"("host");
CREATE INDEX "GitAccount_userId_idx" ON "GitAccount"("userId");
CREATE INDEX "GitAccount_projectId_idx" ON "GitAccount"("projectId");

ALTER TABLE "Application" ADD COLUMN "gitAccountId" TEXT;
