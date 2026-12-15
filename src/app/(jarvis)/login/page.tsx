/**
 * @file page.tsx
 * @description JARVIS Platform login page - Google OAuth only.
 */

"use client";

import { useEffect, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";

function ErrorDisplay({ error }: { error: string | null }) {
  if (!error) return null;

  return (
    <div className="mt-6 rounded-lg border border-red-700 bg-red-900/30 p-4 text-sm text-red-300">
      {error === "unauthorized_email"
        ? "Access denied. Your email is not authorized to access JARVIS."
        : error === "oauth_failed"
          ? "Google authentication failed. Please try again."
          : "Authentication error. Please try again."}
    </div>
  );
}

function LoginContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const error = searchParams.get("error");

  useEffect(() => {
    // Auto-redirect to Google OAuth
    router.push("/api/auth/google/login");
  }, [router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-950 px-4 py-12">
      <div className="w-full max-w-md space-y-8 text-center">
        <div>
          <h1 className="text-4xl font-bold text-white">JARVIS</h1>
          <p className="mt-2 text-gray-400">Personal AI Assistant Platform</p>
        </div>

        <div className="rounded-xl border border-gray-800 bg-gray-900 p-8">
          <div className="mx-auto mb-6 size-12 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />

          <h2 className="mb-2 text-xl font-semibold text-white">
            Redirecting to Google...
          </h2>
          <p className="text-gray-400">
            Please wait while we authenticate you.
          </p>

          <Suspense fallback={null}>
            <ErrorDisplay error={error} />
          </Suspense>

          <p className="mt-6 text-xs text-gray-500">
            If you are not redirected,{" "}
            <a
              href="/api/auth/google/login"
              className="text-blue-400 hover:underline"
            >
              click here
            </a>
          </p>
        </div>

        <p className="text-xs text-gray-500">
          Only authorized account can access JARVIS Platform.
        </p>
      </div>
    </div>
  );
}

export default function JarvisLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-gray-950 px-4 py-12">
          <div className="w-full max-w-md space-y-8 text-center">
            <div>
              <h1 className="text-4xl font-bold text-white">JARVIS</h1>
              <p className="mt-2 text-gray-400">
                Personal AI Assistant Platform
              </p>
            </div>
            <div className="rounded-xl border border-gray-800 bg-gray-900 p-8">
              <div className="mx-auto mb-6 size-12 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
              <h2 className="mb-2 text-xl font-semibold text-white">
                Loading...
              </h2>
            </div>
          </div>
        </div>
      }
    >
      <LoginContent />
    </Suspense>
  );
}
