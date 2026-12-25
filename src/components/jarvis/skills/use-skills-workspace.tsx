import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import { type StatStripItem } from "@/components/ui/stat-strip";
import { useCallback, useEffect, useRef, useState } from "react";
import { Skill } from "./skills-model";

export function useSkillsWorkspace() {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingSkill, setEditingSkill] = useState<Skill | null>(null);
  const [runningSlug, setRunningSlug] = useState<string | null>(null);
  const [versionHistory, setVersionHistory] = useState<
    Record<
      string,
      {
        id: string;
        version: number;
        status: string;
        current: boolean;
      }[]
    >
  >({});
  const [runResult, setRunResult] = useState<{
    slug: string;
    status: string;
    summary: string;
  } | null>(null);
  const runAbortRef = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [formData, setFormData] = useState({
    slug: "",
    name: "",
    description: "",
    category: "ops",
    vaultPath: "",
    isPinnedToDeck: true,
  });

  const fetchSkills = useCallback(async () => {
    try {
      const res = await fetch("/api/jarvis/skills", { cache: "no-store" });
      if (res.ok) {
        setSkills((await res.json()) as Skill[]);
        setCatalogError(null);
      } else {
        setCatalogError("Failed to fetch skills.");
        setNotice({ tone: "bad", text: "Failed to fetch skills." });
      }
    } catch {
      setCatalogError("Failed to fetch skills.");
      setNotice({ tone: "bad", text: "Failed to fetch skills." });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/jarvis/skills", { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to fetch skills.");
        return res.json() as Promise<Skill[]>;
      })
      .then((data) => {
        if (active) {
          setSkills(data);
          setCatalogError(null);
        }
      })
      .catch(() => {
        if (active) {
          setCatalogError("Failed to fetch skills.");
          setNotice({ tone: "bad", text: "Failed to fetch skills." });
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const resetForm = () => {
    setFormData({
      slug: "",
      name: "",
      description: "",
      category: "ops",
      vaultPath: "",
      isPinnedToDeck: true,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = editingSkill
      ? `/api/jarvis/skills/${editingSkill.slug}`
      : "/api/jarvis/skills";
    const method = editingSkill ? "PATCH" : "POST";

    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formData),
    });

    if (res.ok) {
      setShowForm(false);
      setEditingSkill(null);
      resetForm();
      setNotice({
        tone: "ok",
        text: editingSkill ? "Skill updated." : "Skill created.",
      });
      await fetchSkills();
    } else {
      const err = (await res.json().catch(() => ({}))) as { detail?: string };
      setNotice({
        tone: "bad",
        text: err.detail || "Failed to save skill.",
      });
    }
  };

  const handleEdit = (skill: Skill) => {
    setEditingSkill(skill);
    setFormData({
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      category: skill.category,
      vaultPath: skill.vaultPath || "",
      isPinnedToDeck: skill.isPinnedToDeck,
    });
    setShowForm(true);
  };

  const handleStopRun = () => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setRunningSlug(null);
    setNotice({ tone: "ok", text: "Skill execution stopped." });
    void fetch("/api/jarvis/runs/cancel-active", { method: "POST" }).catch(
      () => {},
    );
  };

  const handleRun = async (slug: string) => {
    setRunningSlug(slug);
    runAbortRef.current?.abort();
    const ctrl = new AbortController();
    runAbortRef.current = ctrl;
    try {
      const res = await fetch(`/api/jarvis/skills/${slug}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "auto", effort: "medium" }),
        signal: ctrl.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          status: string;
          cancelled?: boolean;
          summary?: string;
          outputText?: string;
        };
        if (data.cancelled || ctrl.signal.aborted) return;
        setRunResult({
          slug,
          status: data.status,
          summary:
            data.summary ||
            data.outputText ||
            `Skill '${slug}' ${data.status}.`,
        });
        setNotice({
          tone: "ok",
          text: `Skill '${slug}' ${data.status}. Artifact saved & broadcasted to Today.`,
        });
        await fetchSkills();
      } else {
        setNotice({ tone: "bad", text: `Failed to run skill '${slug}'.` });
      }
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setNotice({ tone: "bad", text: `Failed to run skill '${slug}'.` });
    } finally {
      if (runAbortRef.current === ctrl) {
        runAbortRef.current = null;
      }
      setRunningSlug(null);
    }
  };

  const loadVersions = async (slug: string) => {
    try {
      const res = await fetch(`/api/jarvis/skills/${slug}/versions`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setNotice({
          tone: "bad",
          text: `Could not load versions for '${slug}'.`,
        });
        return;
      }
      const payload = (await res.json()) as unknown;
      const rows = Array.isArray(payload)
        ? (payload as {
            id: string;
            version: number;
            status: string;
            current: boolean;
          }[])
        : [];
      setVersionHistory((prev) => ({ ...prev, [slug]: rows }));
    } catch {
      setNotice({
        tone: "bad",
        text: `Could not load versions for '${slug}'.`,
      });
    }
  };

  const handleRollback = async (slug: string) => {
    try {
      const res = await fetch(`/api/jarvis/skills/${slug}/rollback`, {
        method: "POST",
      });
      if (!res.ok) {
        setNotice({ tone: "bad", text: `Could not roll back '${slug}'.` });
        return;
      }
      setNotice({
        tone: "ok",
        text: `Rolled back '${slug}' to the parent version.`,
      });
      await fetchSkills();
      await loadVersions(slug);
    } catch {
      setNotice({ tone: "bad", text: `Could not roll back '${slug}'.` });
    }
  };

  const handleDelete = async (slug: string) => {
    const res = await fetch(`/api/jarvis/skills/${slug}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: `Deleted skill '${slug}'.` });
      await fetchSkills();
    } else {
      setNotice({ tone: "bad", text: "Failed to delete skill." });
    }
  };

  const pinnedCount = skills.filter((s) => s.isPinnedToDeck).length;
  const provenCount = skills.filter(
    (s) => s.lifecycleStage === "proven",
  ).length;

  const stats: StatStripItem[] = [
    { id: "total", label: "Skills", value: skills.length, sublabel: "Total" },
    {
      id: "pinned",
      label: "Pinned to Deck",
      value: pinnedCount,
      sublabel: "Shown on Today",
      href: "/today",
    },
    {
      id: "proven",
      label: "Executed",
      value: provenCount,
      sublabel: "Completed / proven",
      tone: provenCount > 0 ? "ok" : "default",
    },
    {
      id: "artifacts",
      label: "Outputs",
      value: "View",
      sublabel: "Open Artifacts",
      href: "/artifacts",
    },
  ];

  return {
    setEditingSkill,
    resetForm,
    setShowForm,
    notice,
    setNotice,
    stats,
    isLoading,
    catalogError,
    skills,
    runningSlug,
    handleStopRun,
    handleRun,
    handleEdit,
    handleDelete,
    versionHistory,
    loadVersions,
    handleRollback,
    runResult,
    setRunResult,
    showForm,
    editingSkill,
    handleSubmit,
    formData,
    setFormData,
  };
}
export type SkillsWorkspace = ReturnType<typeof useSkillsWorkspace>;
