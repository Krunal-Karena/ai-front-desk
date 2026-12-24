import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { listOwnedBusinesses } from "@/lib/db/tenant";

export const metadata: Metadata = { title: "Dashboard · AI Front Desk" };

export default function DashboardPage() {
  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Your businesses</h1>
        <Link
          href="/dashboard/businesses/new"
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm text-white dark:bg-zinc-100 dark:text-zinc-900"
        >
          New business
        </Link>
      </div>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <BusinessList />
      </Suspense>
    </>
  );
}

async function BusinessList() {
  const user = await requireUser();
  const items = await listOwnedBusinesses(user.id);

  if (items.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-zinc-500 dark:border-zinc-700">
        No businesses yet. Create one to get your embed code.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
      {items.map((business) => (
        <li key={business.id}>
          <Link
            href={`/dashboard/businesses/${business.id}`}
            className="flex items-center justify-between p-4 hover:bg-zinc-50 dark:hover:bg-zinc-900"
          >
            <span className="font-medium">{business.name}</span>
            <span className="text-sm text-zinc-500 capitalize">{business.type}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
