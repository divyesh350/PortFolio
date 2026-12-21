import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import { type StatStripItem } from "@/components/ui/stat-strip";
import { useCallback, useEffect, useState } from "react";
import { Artifact } from "./artifacts-model";

export function useArtifactsWorkspace() {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [selected, setSelected] = useState<Artifact | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingArtifact, setEditingArtifact] = useState<Artifact | null>(null);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [formData, setFormData] = useState({
    title: "",
    kind: "note",
    sourceType: "manual",
    summary: "",
    contentText: "",
    isPinnedApp: false,
  });

  const fetchArtifacts = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/jarvis/artifacts?archived=${showArchived}`,
        { cache: "no-store" },
      );
      if (res.ok) {
        setArtifacts((await res.json()) as Artifact[]);
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to load artifacts." });
    } finally {
      setIsLoading(false);
    }
  }, [showArchived]);

  useEffect(() => {
    let active = true;
    fetch(`/api/jarvis/artifacts?archived=${showArchived}`, {
      cache: "no-store",
    })
      .then((res) => (res.ok ? (res.json() as Promise<Artifact[]>) : null))
      .then((data) => {
        if (active && data) setArtifacts(data);
      })
      .catch(() => {
        if (active)
          setNotice({ tone: "bad", text: "Failed to load artifacts." });
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [showArchived]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (!id) return;
    const controller = new AbortController();
    void fetch(`/api/jarvis/artifacts/${encodeURIComponent(id)}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Artifact unavailable");
        const artifact = (await res.json()) as Artifact;
        if (!controller.signal.aborted) setSelected(artifact);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setNotice({
            tone: "bad",
            text: "Could not open the linked artifact.",
          });
        }
      });
    return () => controller.abort();
  }, []);

  const resetForm = () => {
    setFormData({
      title: "",
      kind: "note",
      sourceType: "manual",
      summary: "",
      contentText: "",
      isPinnedApp: false,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = editingArtifact
      ? `/api/jarvis/artifacts/${editingArtifact.id}`
      : "/api/jarvis/artifacts";
    const method = editingArtifact ? "PATCH" : "POST";

    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formData),
    });

    if (res.ok) {
      setShowForm(false);
      setEditingArtifact(null);
      resetForm();
      setNotice({
        tone: "ok",
        text: editingArtifact ? "Artifact updated." : "Artifact created.",
      });
      await fetchArtifacts();
    } else {
      setNotice({ tone: "bad", text: "Failed to save artifact." });
    }
  };

  const handleEdit = (artifact: Artifact) => {
    setEditingArtifact(artifact);
    setFormData({
      title: artifact.title,
      kind: artifact.kind,
      sourceType: artifact.sourceType,
      summary: artifact.summary || "",
      contentText: artifact.contentText || "",
      isPinnedApp: artifact.isPinnedApp,
    });
    setShowForm(true);
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/jarvis/artifacts/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      if (selected?.id === id) setSelected(null);
      setNotice({ tone: "ok", text: "Artifact deleted." });
      await fetchArtifacts();
    } else {
      setNotice({ tone: "bad", text: "Failed to delete artifact." });
    }
  };

  const handleToggleArchive = async (artifact: Artifact) => {
    const res = await fetch(`/api/jarvis/artifacts/${artifact.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isArchived: !artifact.isArchived }),
    });
    if (res.ok) {
      setNotice({
        tone: "ok",
        text: artifact.isArchived ? "Artifact restored." : "Artifact archived.",
      });
      await fetchArtifacts();
    }
  };

  const pinnedCount = artifacts.filter((a) => a.isPinnedApp).length;
  const stats: StatStripItem[] = [
    {
      id: "count",
      label: showArchived ? "Archived" : "Active Artifacts",
      value: artifacts.length,
      sublabel: "Skill & chat outputs",
    },
    {
      id: "pinned",
      label: "Pinned",
      value: pinnedCount,
      sublabel: "Quick access",
    },
    {
      id: "skills",
      label: "Skill Outputs",
      value: artifacts.filter((a) => a.sourceType === "skill").length,
      sublabel: "Generated runs",
      href: "/skills",
    },
    {
      id: "brain",
      label: "Memory Links",
      value: "Explore",
      sublabel: "Open Brain graph",
      href: "/brain",
    },
  ];

  return {
    showArchived,
    setShowArchived,
    setEditingArtifact,
    resetForm,
    setShowForm,
    notice,
    setNotice,
    stats,
    isLoading,
    artifacts,
    setSelected,
    selected,
    handleToggleArchive,
    handleEdit,
    handleDelete,
    showForm,
    editingArtifact,
    handleSubmit,
    formData,
    setFormData,
  };
}
export type ArtifactsWorkspace = ReturnType<typeof useArtifactsWorkspace>;
