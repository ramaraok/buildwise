import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireGitHubToken } from "@/lib/api-auth";
import { getFileContent, getRepoManifests } from "@/lib/github";
import { collectDependencies } from "@/lib/scan/collect";
import { requireOrgAccess } from "@/lib/org-access";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { org } = body;
    if (!org) {
      return NextResponse.json({ error: "org is required" }, { status: 400 });
    }

    const resolved = await requireGitHubToken(org, body.token);
    if ("response" in resolved) return resolved.response;
    const token = resolved.auth.token;

    const access = await requireOrgAccess(org);
    if ("response" in access) return access.response;

    const repos = await prisma.repository.findMany({
      where: { organizationName: org },
    });

    if (repos.length === 0) {
      return NextResponse.json({ error: "No repos found. Run scan first." }, { status: 400 });
    }

    const results = [];

    for (const repo of repos) {
      try {
        const [owner, repoName] = repo.fullName.split("/");
        const manifests = await getRepoManifests(owner, repoName, token, repo.defaultBranch || undefined);
        const deps = await collectDependencies(
          manifests,
          (path) => getFileContent(owner, repoName, path, token),
          (path, err) => console.error(`Could not parse ${repo.fullName}/${path}:`, err)
        );

        let savedCount = 0;
        for (const dep of deps) {
          try {
            await prisma.dependency.upsert({
              where: {
                repositoryId_groupId_artifactId: {
                  repositoryId: repo.id,
                  groupId: dep.groupId,
                  artifactId: dep.artifactId,
                },
              },
              update: {
                version: dep.version,
                scope: dep.scope,
                ecosystem: dep.ecosystem,
                manifestFiles: dep.files,
              },
              create: {
                repositoryId: repo.id,
                groupId: dep.groupId,
                artifactId: dep.artifactId,
                version: dep.version,
                scope: dep.scope,
                ecosystem: dep.ecosystem,
                manifestFiles: dep.files,
              },
            });
            savedCount++;
          } catch (err) {
            console.error(`Failed to save dependency ${dep.groupId}:${dep.artifactId}:`, err);
          }
        }

        results.push({
          repo: repo.fullName,
          dependenciesFound: savedCount,
        });
      } catch (err) {
        console.error(`Failed to parse dependencies for ${repo.fullName}:`, err);
        results.push({ repo: repo.fullName, error: "Failed to parse" });
      }
    }

    return NextResponse.json({ results });
  } catch (err) {
    console.error("POST /api/parse-dependencies error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
