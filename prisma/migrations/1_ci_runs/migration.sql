-- CreateTable
CREATE TABLE "CiRun" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "organizationName" TEXT NOT NULL,
    "repository" TEXT NOT NULL,
    "workflow" TEXT NOT NULL,
    "event" TEXT,
    "branch" TEXT,
    "commitSha" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "conclusion" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "durationSec" INTEGER NOT NULL DEFAULT 0,
    "cacheConfigured" BOOLEAN,
    "jobs" JSONB NOT NULL,
    "ingestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CiRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CiRun_organizationName_startedAt_idx" ON "CiRun"("organizationName", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CiRun_provider_externalId_key" ON "CiRun"("provider", "externalId");

