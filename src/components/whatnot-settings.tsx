"use client";

import { useState } from "react";
import { CheckCircle2, Plug } from "lucide-react";
import { testWhatnotConnection } from "@/app/admin/actions";

export function WhatnotSettings() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );

  async function check() {
    setBusy(true);
    setResult(null);
    try {
      setResult(await testWhatnotConnection());
    } catch {
      setResult({
        ok: false,
        message:
          "Couldn’t run the check. Refresh Seller Studio and sign in again.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setup-row">
      {result?.ok ? (
        <CheckCircle2 className="connected" size={23} />
      ) : (
        <Plug className="muted" size={23} />
      )}
      <div>
        <strong>Whatnot Seller API</strong>
        <p>
          Check access to your Whatnot products. This won’t change listings or
          sync stock.
        </p>
        <button
          style={{ marginTop: 12, marginBottom: 6 }}
          type="button"
          className="button secondary compact"
          disabled={busy}
          onClick={check}
        >
          {busy ? "Checking…" : "Test Whatnot connection"}
        </button>
        {result && (
          <p role={result.ok ? "status" : "alert"}>{result.message}</p>
        )}
      </div>
    </div>
  );
}
