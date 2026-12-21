import type { Metadata } from "next";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { SignOutButton } from "./sign-out-button";

export const metadata: Metadata = { title: "Dashboard · AI Front Desk" };

export default function DashboardPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-8">
      {/* Static: prerendered into the shell, shows instantly. */}
      <h1 className="text-2xl font-semibold">Dashboard</h1>

      {/* Reads the session (request-time data), so it must sit behind Suspense. */}
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <Account />
      </Suspense>
    </main>
  );
}

async function Account() {
  const user = await requireUser();
  return (
    <div className="flex items-center justify-between rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <p>
        Signed in as <strong>{user.name}</strong> ({user.email})
      </p>
      <SignOutButton />
    </div>
  );
}
