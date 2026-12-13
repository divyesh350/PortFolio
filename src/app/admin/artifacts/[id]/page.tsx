import { connection } from "next/server";
import Link from "next/link";

export default async function ArtifactFullPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;
  return (
    <div className="admin-command-deck flex min-h-screen flex-col bg-bg p-4">
      <header className="mb-4 flex items-center justify-between">
        <Link href="/admin" className="text-sm text-ink-soft">
          ← Command Center
        </Link>
      </header>
      <iframe
        title="Artifact preview"
        className="min-h-[80vh] w-full border border-line"
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        src={`/api/jarvis/artifacts/${id}/preview`}
      />
    </div>
  );
}
