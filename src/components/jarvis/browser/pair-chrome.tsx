"use client";
import { useState, useEffect } from "react";
export default function PairChrome({
  revokeOnly = false,
}: {
  revokeOnly?: boolean;
}) {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!code) return;
    const id = setTimeout(() => setCode(""), 120000);
    return () => clearTimeout(id);
  }, [code]);
  async function run(op: "code" | "revoke") {
    setBusy(true);
    setCode("");
    setMessage("");
    try {
      const res = await fetch("/api/browser/personal-chrome/" + op, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw Error();
      if (op === "code") setCode((await res.json()).code);
      else setMessage("Personal Chrome disconnected.");
    } catch {
      setMessage("Could not update pairing.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {!revokeOnly && (
        <button
          type="button"
          disabled={busy}
          onClick={() => run("code")}
          className="min-h-9 rounded-lg border border-cd-line px-3"
        >
          Pair Chrome
        </button>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => run("revoke")}
        className="min-h-9 px-2 underline"
      >
        Disconnect Personal Chrome
      </button>
      <span role="status">
        {code ? (
          <>
            Enter <strong className="font-mono select-all">{code}</strong> in
            the extension within two minutes.
          </>
        ) : (
          message
        )}
      </span>
    </div>
  );
}
