-- AI agents deploy new services through MCP: secret and registry requests, human
-- confirmations, per-project connection scope, and "What the agent did" per project
ALTER TABLE "Application" ADD COLUMN "sourceCheck" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Application" ADD COLUMN "createdVia" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AuditEvent" ADD COLUMN "projectId" TEXT;
ALTER TABLE "AuditEvent" ADD COLUMN "via" TEXT NOT NULL DEFAULT '';
CREATE INDEX "AuditEvent_projectId_createdAt_idx" ON "AuditEvent"("projectId", "createdAt");
ALTER TABLE "OAuthGrant" ADD COLUMN "projectIds" TEXT NOT NULL DEFAULT '';

CREATE TABLE "AgentRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "userId" TEXT NOT NULL,
    "connection" TEXT NOT NULL,
    "connectionName" TEXT NOT NULL DEFAULT '',
    "projectId" TEXT,
    "applicationId" TEXT,
    "action" TEXT NOT NULL DEFAULT '',
    "payload" TEXT NOT NULL DEFAULT '{}',
    "message" TEXT NOT NULL DEFAULT '',
    "result" TEXT NOT NULL DEFAULT '{}',
    "expiresAt" DATETIME NOT NULL,
    "completedAt" DATETIME,
    "completedByEmail" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AgentRequest_applicationId_status_idx" ON "AgentRequest"("applicationId", "status");
CREATE INDEX "AgentRequest_projectId_createdAt_idx" ON "AgentRequest"("projectId", "createdAt");
CREATE INDEX "AgentRequest_connection_createdAt_idx" ON "AgentRequest"("connection", "createdAt");
