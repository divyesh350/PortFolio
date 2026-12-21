import { Search } from "lucide-react";
import type { ObsidianWorkspace } from "./use-obsidian-workspace";
export default function FiltersPanel({
  searchQuery,
  setSearchQuery,
  selectedFolder,
  setSelectedFolder,
  folders,
}: ObsidianWorkspace) {
  return (
    <>
      {" "}
      <div className="mb-5 flex flex-col gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md sm:flex-row">
        <div className="relative flex-1">
          <Search
            className="absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-cd-faint"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search notes by title, path, or #tag…"
            className="w-full rounded-lg border border-cd-line bg-cd-bg py-2 pr-3 pl-9 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
        </div>
        <select
          value={selectedFolder}
          onChange={(e) => setSelectedFolder(e.target.value)}
          className="min-w-[210px] rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
        >
          <option value="">All Folders ({folders.length})</option>
          {folders.map((folder) => (
            <option key={folder} value={folder}>
              {folder}
            </option>
          ))}
        </select>
      </div>
    </>
  );
}
