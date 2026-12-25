"use client";

import { useTransition } from "react";

export function DeleteSourceButton(props: { title: string; onDelete: () => Promise<void> }) {
  const [pending, startTransition] = useTransition();

  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        if (confirm(`Remove "${props.title}"? The receptionist will stop using it.`)) {
          startTransition(props.onDelete);
        }
      }}
      className="text-sm text-red-600 hover:underline disabled:opacity-50"
    >
      {pending ? "Removing…" : "Remove"}
    </button>
  );
}
