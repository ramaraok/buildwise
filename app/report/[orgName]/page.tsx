import { Suspense } from "react";
import ReportContent from "./ReportContent";

interface Props {
  params: { orgName: string };
  searchParams: { duration?: string; builds?: string; cost?: string; days?: string };
}

export default function ReportPage({ params, searchParams }: Props) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600" />
        </div>
      }
    >
      <ReportContent orgName={params.orgName} searchParams={searchParams} />
    </Suspense>
  );
}
