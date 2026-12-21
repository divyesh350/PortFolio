import { writeRecord } from "./records";
import { useState } from "react";
import { FinanceBudget, RecurringCommitment } from "./life-os-model";

import type { useLifeData } from "./use-life-data";
export function useFinance({
  fetchData,
  setNotice,
}: Pick<ReturnType<typeof useLifeData>, "fetchData" | "setNotice">) {
  const [newEntryDesc, setNewEntryDesc] = useState("");
  const [newEntryRupees, setNewEntryRupees] = useState("");
  const [newEntryCategory, setNewEntryCategory] = useState("general");
  const [newEntryType, setNewEntryType] = useState("expense");

  // --- Finance Budgets ---
  const updateBudget = async (
    budget: FinanceBudget,
    field: keyof FinanceBudget,
    value: string | number | boolean,
  ) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/finance/budgets/${budget.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      },
    );
    if (res.ok) await fetchData("budgets");
  };

  // --- Finance Entries ---
  const createFinanceEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const rupees = Number(newEntryRupees);
    if (!newEntryDesc.trim() || !Number.isFinite(rupees) || rupees <= 0) return;
    const res = await writeRecord(setNotice, "/api/life-os/finance/entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: rupees,
        amountPaise: Math.round(rupees * 100),
        type: newEntryType,
        category: newEntryCategory,
        description: newEntryDesc.trim(),
      }),
    });
    if (res.ok) {
      setNewEntryDesc("");
      setNewEntryRupees("");
      setNotice({
        tone: "ok",
        text: `Logged ₹${rupees.toFixed(0)} ${newEntryType}.`,
      });
      await fetchData("entries", "budgets");
    }
  };

  const deleteFinanceEntry = async (id: string) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/finance/entries/${id}`,
      {
        method: "DELETE",
      },
    );
    if (res.ok) {
      setNotice({ tone: "ok", text: "Entry deleted." });
      await fetchData("entries", "budgets");
    }
  };

  // --- Finance Commitments ---
  const updateCommitment = async (
    commitment: RecurringCommitment,
    field: keyof RecurringCommitment,
    value: string | number | boolean,
  ) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/finance/commitments/${commitment.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      },
    );
    if (res.ok) await fetchData("commitments");
  };
  return {
    createFinanceEntry,
    newEntryDesc,
    setNewEntryDesc,
    newEntryRupees,
    setNewEntryRupees,
    newEntryCategory,
    setNewEntryCategory,
    newEntryType,
    setNewEntryType,
    deleteFinanceEntry,
    updateBudget,
    updateCommitment,
  };
}
