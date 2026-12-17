-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "emailVerified" TIMESTAMP(3),
    "image" TEXT,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "Repository" (
    "id" TEXT NOT NULL,
    "repoId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "language" TEXT,
    "manifestType" TEXT,
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organizationName" TEXT,
    "userId" TEXT,
    "defaultBranch" TEXT,
    "isPrivate" BOOLEAN,

    CONSTRAINT "Repository_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dependency" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "scope" TEXT,
    "ecosystem" TEXT NOT NULL DEFAULT 'Maven',
    "manifestFiles" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "Dependency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CVE" (
    "id" TEXT NOT NULL,
    "dependencyId" TEXT NOT NULL,
    "cveId" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "fixedVersion" TEXT,
    "publishedDate" TIMESTAMP(3) NOT NULL,
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reachability" TEXT,
    "reachabilityTrace" JSONB,
    "reachabilityCheckedAt" TIMESTAMP(3),

    CONSTRAINT "CVE_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EndOfLife" (
    "id" TEXT NOT NULL,
    "dependencyId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "eolDate" TIMESTAMP(3),
    "eosDate" TIMESTAMP(3),
    "isEol" BOOLEAN NOT NULL DEFAULT false,
    "isEos" BOOLEAN NOT NULL DEFAULT false,
    "latestVersion" TEXT,
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EndOfLife_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LibraryStatus" (
    "id" TEXT NOT NULL,
    "dependencyId" TEXT NOT NULL,
    "latestVersion" TEXT NOT NULL,
    "lastReleaseDate" TIMESTAMP(3) NOT NULL,
    "isAbandoned" BOOLEAN NOT NULL DEFAULT false,
    "majorVersionsBehind" INTEGER NOT NULL DEFAULT 0,
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LibraryStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FixRequest" (
    "id" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "ecosystem" TEXT NOT NULL,
    "packageName" TEXT NOT NULL,
    "fromVersion" TEXT NOT NULL,
    "toVersion" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "trigger" TEXT NOT NULL DEFAULT 'manual',
    "branch" TEXT,
    "prUrl" TEXT,
    "error" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgAccess" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "org" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrgAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_token_key" ON "VerificationToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_identifier_token_key" ON "VerificationToken"("identifier", "token");

-- CreateIndex
CREATE UNIQUE INDEX "Repository_repoId_key" ON "Repository"("repoId");

-- CreateIndex
CREATE UNIQUE INDEX "Repository_fullName_key" ON "Repository"("fullName");

-- CreateIndex
CREATE INDEX "Repository_organizationName_idx" ON "Repository"("organizationName");

-- CreateIndex
CREATE INDEX "Repository_scannedAt_idx" ON "Repository"("scannedAt");

-- CreateIndex
CREATE INDEX "Dependency_groupId_artifactId_idx" ON "Dependency"("groupId", "artifactId");

-- CreateIndex
CREATE UNIQUE INDEX "Dependency_repositoryId_groupId_artifactId_key" ON "Dependency"("repositoryId", "groupId", "artifactId");

-- CreateIndex
CREATE INDEX "CVE_severity_idx" ON "CVE"("severity");

-- CreateIndex
CREATE UNIQUE INDEX "CVE_dependencyId_cveId_key" ON "CVE"("dependencyId", "cveId");

-- CreateIndex
CREATE UNIQUE INDEX "EndOfLife_dependencyId_key" ON "EndOfLife"("dependencyId");

-- CreateIndex
CREATE INDEX "EndOfLife_isEol_idx" ON "EndOfLife"("isEol");

-- CreateIndex
CREATE INDEX "EndOfLife_isEos_idx" ON "EndOfLife"("isEos");

-- CreateIndex
CREATE UNIQUE INDEX "LibraryStatus_dependencyId_key" ON "LibraryStatus"("dependencyId");

-- CreateIndex
CREATE INDEX "LibraryStatus_isAbandoned_idx" ON "LibraryStatus"("isAbandoned");

-- CreateIndex
CREATE INDEX "FixRequest_repositoryId_packageName_idx" ON "FixRequest"("repositoryId", "packageName");

-- CreateIndex
CREATE INDEX "FixRequest_createdAt_idx" ON "FixRequest"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrgAccess_userId_org_key" ON "OrgAccess"("userId", "org");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dependency" ADD CONSTRAINT "Dependency_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CVE" ADD CONSTRAINT "CVE_dependencyId_fkey" FOREIGN KEY ("dependencyId") REFERENCES "Dependency"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EndOfLife" ADD CONSTRAINT "EndOfLife_dependencyId_fkey" FOREIGN KEY ("dependencyId") REFERENCES "Dependency"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryStatus" ADD CONSTRAINT "LibraryStatus_dependencyId_fkey" FOREIGN KEY ("dependencyId") REFERENCES "Dependency"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FixRequest" ADD CONSTRAINT "FixRequest_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

