/**
 * @file page.tsx
 * @description JARVIS Obsidian Vault Browser.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

interface Note {
  id: string;
  relativePath: string;
  folder: string;
  title: string;
  tags: string[];
  lastIndexedAt: string;
}

export default function ObsidianPage() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedFolder, setSelectedFolder] = useState("");
  const folders = [...new Set(notes.map((n) => n.folder))].sort();

  const fetchNotes = useCallback(async () => {
    try {
      const res = await fetch("/api/obsidian/notes?limit=500");
      if (res.ok) {
        const data = await res.json();
        setNotes(data);
      }
    } catch (error) {
      console.error("Failed to fetch notes:", error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchNotes();
    })();
  }, [fetchNotes]);

  const filteredNotes = notes.filter((note) => {
    const matchesSearch =
      searchQuery === "" ||
      note.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      note.tags.some((t) =>
        t.toLowerCase().includes(searchQuery.toLowerCase()),
      );
    const matchesFolder =
      selectedFolder === "" || note.folder === selectedFolder;
    return matchesSearch && matchesFolder;
  });

  return (
    <div className="flex min-h-screen flex-col bg-gray-950 text-gray-100">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-gray-900/80 backdrop-blur-sm">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-4">
              <Link href="/chat" className="text-xl font-bold text-white">
                JARVIS
              </Link>
              <nav className="hidden items-center gap-6 text-sm md:flex">
                <Link href="/chat" className="text-gray-400 hover:text-white">
                  Chat
                </Link>
                <Link href="/skills" className="text-gray-400 hover:text-white">
                  Skills
                </Link>
                <Link
                  href="/artifacts"
                  className="text-gray-400 hover:text-white"
                >
                  Artifacts
                </Link>
                <Link
                  href="/life-os"
                  className="text-gray-400 hover:text-white"
                >
                  Life OS
                </Link>
                <Link href="/obsidian" className="font-medium text-violet-400">
                  Obsidian
                </Link>
                <Link
                  href="/browser"
                  className="text-gray-400 hover:text-white"
                >
                  Browser
                </Link>
                <Link
                  href="/recruiter"
                  className="text-gray-400 hover:text-white"
                >
                  Recruiter
                </Link>
                <Link
                  href="/settings"
                  className="text-gray-400 hover:text-white"
                >
                  Settings
                </Link>
              </nav>
            </div>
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
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-white">Obsidian Vault</h1>
          <p className="mt-1 text-gray-400">
            Browse and search your second brain
          </p>
        </div>

        {/* Search & Filters */}
        <div className="mb-6 rounded-xl border border-gray-800 bg-gray-900 p-4">
          <div className="flex flex-col gap-4 sm:flex-row">
            <div className="relative flex-1">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notes by title or tags..."
                className="w-full rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 pl-10 text-white placeholder-gray-500 focus:border-transparent focus:ring-2 focus:ring-violet-500 focus:outline-none"
              />
              <svg
                className="absolute top-1/2 left-3 size-5 -translate-y-1/2 text-gray-500"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                />
              </svg>
            </div>
            <select
              value={selectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
              className="min-w-[200px] rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-white focus:border-transparent focus:ring-2 focus:ring-violet-500 focus:outline-none"
            >
              <option value="">All Folders</option>
              {folders.map((folder) => (
                <option key={folder} value={folder}>
                  {folder}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Notes List */}
        <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
          {isLoading ? (
            <div className="p-8 text-center text-gray-400">Loading...</div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="border-b border-gray-800 bg-gray-950">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Title
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Folder
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Tags
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Last Indexed
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800">
                    {filteredNotes.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-6 py-12 text-center text-gray-400"
                        >
                          {notes.length === 0
                            ? "No notes indexed yet. Run vault sync to index your Obsidian vault."
                            : "No notes match your search."}
                        </td>
                      </tr>
                    ) : (
                      filteredNotes.map((note) => (
                        <tr
                          key={note.id}
                          className="cursor-pointer hover:bg-gray-950"
                        >
                          <td className="px-6 py-4">
                            <div className="max-w-xs truncate font-medium text-white">
                              {note.title}
                            </div>
                            <div className="max-w-xs truncate font-mono text-xs text-gray-500">
                              {note.relativePath}
                            </div>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-300">
                            {note.folder}
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex flex-wrap gap-1">
                              {note.tags.slice(0, 3).map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded-sm bg-gray-800 px-2 py-0.5 text-xs text-gray-300"
                                >
                                  {tag}
                                </span>
                              ))}
                              {note.tags.length > 3 && (
                                <span className="px-2 py-0.5 text-xs text-gray-500">
                                  +{note.tags.length - 3}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-400">
                            {new Date(note.lastIndexedAt).toLocaleDateString()}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {/* Sync Button */}
        <div className="mt-6 text-center">
          <button
            onClick={async () => {
              const res = await fetch("/api/obsidian/sync", { method: "POST" });
              if (res.ok) {
                alert("Vault sync triggered!");
                fetchNotes();
              } else {
                alert("Failed to trigger sync");
              }
            }}
            className="rounded-xl bg-violet-600 px-6 py-3 font-medium text-white transition-colors hover:bg-violet-700"
          >
            Sync Vault
          </button>
        </div>
      </main>
    </div>
  );
}
