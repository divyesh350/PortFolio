"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { PlacesSearchPayload } from "@/server/jarvis/places/places-service";

interface PlacesResultsTableProps {
  payload: PlacesSearchPayload;
}

export function PlacesResultsTable({ payload }: PlacesResultsTableProps) {
  const [note, setNote] = useState<string | null>(null);

  async function run(action: "save_brain" | "create_tasks" | "export_csv") {
    const res = await fetch("/api/jarvis/places/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, places: payload.results }),
    });
    if (action === "export_csv" && res.ok) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "places.csv";
      link.click();
      URL.revokeObjectURL(url);
      setNote("CSV downloaded.");
      return;
    }
    const json = await res.json().catch(() => null);
    setNote(res.ok ? "Saved." : json?.error || "Action failed.");
  }

  if (payload.status === "setup_required") {
    return (
      <p className="text-xs font-mono text-gold">
        {payload.message} Open Connections to add a Places key.
      </p>
    );
  }

  if (payload.status === "empty" || payload.results.length === 0) {
    return (
      <p className="text-xs font-mono text-mute">
        {payload.message || "No places matched."} Query: {payload.query}. Calls:{" "}
        {payload.estimatedCalls}.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-left text-xs text-ink">
          <thead className="font-mono text-[10px] uppercase text-mute">
            <tr>
              <th className="px-2 py-1">Name</th>
              <th className="px-2 py-1">Area</th>
              <th className="px-2 py-1">Rating</th>
              <th className="px-2 py-1">Phone</th>
              <th className="px-2 py-1">Maps</th>
              <th className="px-2 py-1">Website on Google</th>
            </tr>
          </thead>
          <tbody>
            {payload.results.map((place) => (
              <tr key={place.id} className="border-t border-line">
                <td className="px-2 py-1">{place.name}</td>
                <td className="px-2 py-1">{place.area}</td>
                <td className="px-2 py-1">{place.rating ?? "—"}</td>
                <td className="px-2 py-1">{place.phone ?? "—"}</td>
                <td className="px-2 py-1">
                  {place.mapsUrl ? (
                    <a
                      href={place.mapsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-gold"
                    >
                      Map
                    </a>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-2 py-1">
                  {place.websiteUri ? place.websiteUri : "No website on Google"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void run("save_brain")}
        >
          Save to Brain
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void run("export_csv")}
        >
          Export CSV
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void run("create_tasks")}
        >
          Create tasks
        </Button>
      </div>
      {note ? <p className="text-[11px] font-mono text-mute">{note}</p> : null}
    </div>
  );
}
