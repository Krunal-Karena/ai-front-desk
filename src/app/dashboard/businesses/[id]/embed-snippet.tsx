"use client";

import { useState } from "react";

/** The one-line script tag a business pastes into its website. */
export function EmbedSnippet({ publicKey, snippet }: { publicKey: string; snippet: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(snippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <section className="flex flex-col gap-2 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">Embed code</h2>
        <button onClick={copy} className="text-sm underline">
          {copied ? "Copied!" : "Copy"}
        </button>
      </div>
      <code className="overflow-x-auto rounded bg-zinc-100 p-3 text-xs whitespace-pre dark:bg-zinc-900">
        {snippet}
      </code>
      <p className="text-xs text-zinc-500">
        Public key <code>{publicKey}</code>. Not a secret: it only identifies this business. The
        widget itself arrives in a later step; until then this snippet won&apos;t load anything.
      </p>
    </section>
  );
}
