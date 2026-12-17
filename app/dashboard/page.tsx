"use client";

import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, Suspense } from "react";
import CostCalculator from "@/components/CostCalculator";
import SecurityDashboard from "@/components/SecurityDashboard";
import Link from "next/link";

function DashboardContent() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const org = searchParams.get("org") || "";

  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/");
    }
    if (status === "authenticated" && !org) {
      router.push("/");
    }
  }, [status, org, router]);

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600" />
      </div>
    );
  }

  if (!org) return null;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
      {/* Nav */}
      <nav className="border-b border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/" className="flex items-center gap-1">
              <span className="text-xl font-black text-blue-600">Build</span>
              <span className="text-xl font-black text-gray-900 dark:text-white">Wise</span>
            </Link>
            <span className="text-gray-400">/</span>
            <span className="text-sm font-semibold text-gray-700 dark:text-gray-300">{org}</span>
          </div>
          <div className="flex items-center gap-3">
            <Link
              href={`/report/${org}`}
              className="text-sm text-blue-600 hover:text-blue-700 font-medium"
              target="_blank"
            >
              View Report →
            </Link>
            <span className="text-sm text-gray-500 dark:text-gray-400">{session?.user?.name}</span>
          </div>
        </div>
      </nav>

      <div className="max-w-7xl mx-auto px-4 py-8 space-y-8">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            Analysis: <span className="text-blue-600">{org}</span>
          </h1>
          <Link
            href="/"
            className="text-sm text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
          >
            ← Scan another org
          </Link>
        </div>

        {/* Cost Calculator */}
        <section>
          <CostCalculator org={org} />
        </section>

        {/* Security Dashboard */}
        <section>
          <SecurityDashboard org={org} />
        </section>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600" />
        </div>
      }
    >
      <DashboardContent />
    </Suspense>
  );
}
