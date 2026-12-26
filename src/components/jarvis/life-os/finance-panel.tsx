import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Switch } from "@/components/ui/switch";
import { formatIstDate } from "@/lib/ist-format";
import { Trash2, Wallet } from "lucide-react";
import { ENTRY_CATEGORY_OPTIONS, ENTRY_TYPE_OPTIONS } from "./life-os-model";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function FinancePanel({
  createFinanceEntry,
  newEntryDesc,
  setNewEntryDesc,
  newEntryRupees,
  setNewEntryRupees,
  newEntryCategory,
  setNewEntryCategory,
  newEntryType,
  setNewEntryType,
  entries,
  deleteFinanceEntry,
  budgets,
  updateBudget,
  commitments,
  updateCommitment,
}: LifeOsWorkspace) {
  return (
    <>
      <div className="space-y-4">
        <p className="font-mono text-3xs text-cd-muted">
          Transactions ({entries.length}) · Monthly budgets ({budgets.length}) ·
          Commitments ({commitments.length}) · Planning stays off the ledger
        </p>
        <form
          onSubmit={createFinanceEntry}
          className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
        >
          <input
            type="text"
            id="entryDesc"
            name="entryDesc"
            value={newEntryDesc}
            onChange={(e) => setNewEntryDesc(e.target.value)}
            placeholder="Description…"
            className="min-w-[180px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="number"
            min="1"
            step="1"
            id="entryRupees"
            name="entryRupees"
            value={newEntryRupees}
            onChange={(e) => setNewEntryRupees(e.target.value)}
            placeholder="₹ Amount"
            className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          />
          <select
            id="entryCategory"
            name="entryCategory"
            value={newEntryCategory}
            onChange={(e) => setNewEntryCategory(e.target.value)}
            className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {ENTRY_CATEGORY_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            id="entryType"
            name="entryType"
            value={newEntryType}
            onChange={(e) => setNewEntryType(e.target.value)}
            className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {ENTRY_TYPE_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <Button type="submit" variant="primary" size="default">
            <Wallet className="size-3.5" />
            <span>Log Entry</span>
          </Button>
        </form>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md lg:col-span-2">
            <h3 className="mb-3 font-mono text-3xs tracking-label text-cd-muted uppercase">
              Recent ledger entries
            </h3>
            {entries.length === 0 ? (
              <p className="py-6 text-center font-mono text-xs text-cd-faint">
                No entries recorded yet.
              </p>
            ) : (
              <ul className="divide-y divide-cd-line text-xs">
                {entries.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-cd-text">
                        {entry.description}
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        {entry.category} ·{" "}
                        {formatIstDate(entry.date) ?? entry.date}
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="shrink-0 font-mono text-xs font-semibold text-cd-text tabular-nums">
                        {entry.type === "income" ? "+" : "-"}₹
                        {(entry.amountPaise
                          ? entry.amountPaise / 100
                          : entry.amount
                        ).toLocaleString("en-IN")}
                      </span>
                      <ConfirmDialog
                        title="Void entry"
                        description={`Void "${entry.description}" and keep the history?`}
                        onConfirm={() => deleteFinanceEntry(entry.id)}
                        trigger={
                          <Button variant="ghost" size="sm">
                            <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                          </Button>
                        }
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-4">
            <div className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
              <h3 className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
                Monthly budgets ({budgets.length})
              </h3>
              {budgets.length === 0 ? (
                <p className="font-mono text-xs text-cd-faint">
                  No category budgets configured.
                </p>
              ) : (
                <ul className="space-y-2 text-xs">
                  {budgets.map((b) => (
                    <li
                      key={b.id}
                      className="flex items-center justify-between"
                    >
                      <span className="text-cd-text capitalize">
                        {b.category}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-cd-muted tabular-nums">
                          ₹{(b.monthlyLimitPaise / 100).toLocaleString("en-IN")}
                        </span>
                        <Switch
                          checked={b.isActive}
                          onCheckedChange={(c) =>
                            updateBudget(b, "isActive", c)
                          }
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
              <h3 className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
                Commitments ({commitments.length})
              </h3>
              {commitments.length === 0 ? (
                <p className="font-mono text-xs text-cd-faint">
                  No recurring commitments.
                </p>
              ) : (
                <ul className="space-y-2 text-xs">
                  {commitments.map((c) => (
                    <li
                      key={c.id}
                      className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <span className="truncate text-cd-text">
                        {c.title} (day {c.dayOfMonth})
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 font-mono text-cd-muted tabular-nums">
                          ₹{(c.amountPaise / 100).toLocaleString("en-IN")}
                        </span>
                        <Switch
                          checked={c.isActive}
                          onCheckedChange={(checked) =>
                            updateCommitment(c, "isActive", checked)
                          }
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
