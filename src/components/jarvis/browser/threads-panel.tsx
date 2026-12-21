import { cn } from "@/lib/cn";
import { formatIstTime } from "@/lib/ist-format";
import {
  Check,
  PanelLeftClose,
  Pencil,
  Pin,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { ACTIVE_SESSION_STATUSES } from "./browser-model";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function ThreadsPanel({
  desktopSidebarOpen,
  mobileDrawerOpen,
  handleCreateChat,
  setDesktopSidebarOpen,
  setMobileDrawerOpen,
  chatSearch,
  setChatSearch,
  filteredChats,
  activeChatId,
  editingChatId,
  handleRenameChat,
  editingTitle,
  setEditingTitle,
  setEditingChatId,
  selectChat,
  handleTogglePinChat,
  handleDeleteChat,
}: BrowserWorkspace) {
  return (
    <>
      {desktopSidebarOpen || mobileDrawerOpen ? (
        <aside
          className={cn(
            "h-[clamp(24rem,calc(100dvh-25rem),35rem)] w-60 shrink-0 flex-col rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md",
            desktopSidebarOpen ? "md:flex" : "md:hidden",
            mobileDrawerOpen
              ? "max-md:fixed max-md:inset-y-16 max-md:left-3 max-md:z-40 max-md:flex max-md:h-auto max-md:shadow-2xl"
              : "max-md:hidden",
          )}
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="font-mono text-3xs font-bold tracking-eyebrow text-cd-muted uppercase">
              Browser Chats
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCreateChat()}
                title="New Browser Chat"
                className="inline-flex items-center gap-1 rounded-lg bg-cd-btn-bg px-2 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
              >
                <Plus className="size-3" aria-hidden="true" />
                <span>New</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setDesktopSidebarOpen(false);
                  setMobileDrawerOpen(false);
                }}
                aria-label="Hide browser chats sidebar"
                className="rounded-lg p-1 text-cd-muted hover:text-cd-text"
              >
                <PanelLeftClose className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="relative mb-2.5">
            <Search
              className="pointer-events-none absolute top-2.5 left-2.5 size-3 text-cd-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={chatSearch}
              onChange={(e) => setChatSearch(e.target.value)}
              placeholder="Search chats…"
              className="w-full rounded-lg border border-cd-line bg-cd-bg/80 py-1.5 pr-2.5 pl-7 font-mono text-3xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
            />
          </div>

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
            {filteredChats.length === 0 ? (
              <p className="px-2 py-6 text-center font-mono text-3xs text-cd-muted">
                No browser chats yet. Click &ldquo;New&rdquo; or run a command.
              </p>
            ) : (
              filteredChats.map((c) => {
                const isActive = c.id === activeChatId;
                const isEditing = editingChatId === c.id;
                const hasLive =
                  c.browserSessionStatus &&
                  ACTIVE_SESSION_STATUSES.has(c.browserSessionStatus);
                return (
                  <div
                    key={c.id}
                    className={cn(
                      "group flex items-center justify-between gap-1.5 rounded-xl border px-2.5 py-2 transition-colors",
                      isActive
                        ? "border-cd-text bg-cd-bg/90 text-cd-text"
                        : "border-transparent text-cd-muted hover:border-cd-line hover:bg-cd-bg/50 hover:text-cd-text",
                    )}
                  >
                    {isEditing ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleRenameChat(c.id);
                        }}
                        className="flex flex-1 items-center gap-1"
                      >
                        <input
                          type="text"
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          autoFocus
                          className="min-w-0 flex-1 rounded-sm border border-cd-line bg-cd-surface px-1.5 py-0.5 text-xs text-cd-text focus:border-cd-text focus:outline-none"
                        />
                        <button
                          type="submit"
                          aria-label="Save title"
                          className="p-0.5 text-cd-ok"
                        >
                          <Check className="size-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingChatId(null)}
                          aria-label="Cancel rename"
                          className="p-0.5 text-cd-muted"
                        >
                          <X className="size-3" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => void selectChat(c)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            {c.pinned ? (
                              <Pin
                                className="size-2.5 shrink-0 text-cd-text"
                                aria-hidden="true"
                              />
                            ) : null}
                            {hasLive ? (
                              <span
                                className="size-1.5 shrink-0 rounded-full bg-cd-ok"
                                title={`Session ${c.browserSessionStatus}`}
                              />
                            ) : null}
                            <span className="truncate text-xs font-medium">
                              {c.title}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 font-mono text-3xs text-cd-faint">
                            <span>{c.messageCount ?? 0} msgs</span>
                            <span>·</span>
                            <span>
                              {formatIstTime(c.lastMessageAt) || "recent"}
                            </span>
                          </div>
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0">
                          <button
                            type="button"
                            onClick={() => void handleTogglePinChat(c)}
                            title={c.pinned ? "Unpin" : "Pin"}
                            aria-label={c.pinned ? "Unpin" : "Pin"}
                            className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                          >
                            <Pin className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingChatId(c.id);
                              setEditingTitle(c.title);
                            }}
                            title="Rename"
                            aria-label="Rename"
                            className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                          >
                            <Pencil className="size-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteChat(c.id)}
                            title="Delete"
                            aria-label="Delete"
                            className="rounded-sm p-1 text-cd-muted hover:text-cd-bad"
                          >
                            <Trash2 className="size-3" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      ) : null}
    </>
  );
}
