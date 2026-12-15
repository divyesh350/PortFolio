/**
 * @file page.tsx
 * @description Admin CMS Dashboard - Portfolio content overview.
 */

import Link from "next/link";

export default function AdminDashboardPage() {
  const stats = [
    { label: "Projects", count: "—", href: "/admin/projects", icon: "📁" },
    { label: "Experience", count: "—", href: "/admin/experience", icon: "💼" },
    { label: "Skills", count: "—", href: "/admin/skills", icon: "⚡" },
    { label: "Resume", count: "—", href: "/admin/resume", icon: "📄" },
  ];

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-gray-900/80 backdrop-blur-sm">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-8">
              <Link href="/admin" className="text-xl font-bold text-white">
                Portfolio Admin
              </Link>
              <nav className="hidden items-center gap-6 md:flex">
                <Link
                  href="/admin/projects"
                  className="text-sm font-medium text-gray-300 transition-colors hover:text-white"
                >
                  Projects
                </Link>
                <Link
                  href="/admin/experience"
                  className="text-sm font-medium text-gray-300 transition-colors hover:text-white"
                >
                  Experience
                </Link>
                <Link
                  href="/admin/skills"
                  className="text-sm font-medium text-gray-300 transition-colors hover:text-white"
                >
                  Skills
                </Link>
                <Link
                  href="/admin/resume"
                  className="text-sm font-medium text-gray-300 transition-colors hover:text-white"
                >
                  Resume
                </Link>
              </nav>
            </div>
            <div className="flex items-center gap-4">
              <Link
                href="/"
                target="_blank"
                className="text-sm text-gray-400 hover:text-white"
              >
                View Portfolio
              </Link>
              <form action="/api/auth/logout" method="POST">
                <button
                  type="submit"
                  className="text-sm text-gray-400 hover:text-white"
                >
                  Sign out
                </button>
              </form>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-white">Dashboard</h1>
          <p className="mt-1 text-gray-400">Manage your portfolio content</p>
        </div>

        {/* Stats Grid */}
        <div className="mb-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {stats.map((stat) => (
            <Link
              key={stat.label}
              href={stat.href}
              className="rounded-xl border border-gray-800 bg-gray-900 p-6 transition-colors hover:border-gray-700"
            >
              <div className="flex items-center gap-4">
                <span className="text-3xl">{stat.icon}</span>
                <div>
                  <p className="text-sm text-gray-400">{stat.label}</p>
                  <p className="text-2xl font-bold text-white">{stat.count}</p>
                </div>
              </div>
            </Link>
          ))}
        </div>

        {/* Quick Actions */}
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-6">
          <h2 className="mb-4 text-lg font-semibold text-white">
            Quick Actions
          </h2>
          <div className="flex flex-wrap gap-3">
            <Link
              href="/admin/projects"
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700"
            >
              + Add Project
            </Link>
            <Link
              href="/admin/experience"
              className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-green-700"
            >
              + Add Experience
            </Link>
            <Link
              href="/admin/skills"
              className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-purple-700"
            >
              + Add Skill Group
            </Link>
            <Link
              href="/admin/resume"
              className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-orange-700"
            >
              Upload Resume
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
