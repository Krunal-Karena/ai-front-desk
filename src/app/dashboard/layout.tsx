import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { SignOutButton } from "./sign-out-button";

/**
 * Dashboard shell. The header is static (prerendered); the account part reads
 * the session, so it streams in behind Suspense without blocking the page.
 */
export default function DashboardLayout({ children }: LayoutProps<"/dashboard">) {
  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b border-zinc-200 dark:border-zinc-800">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between p-4">
          <Link href="/dashboard" className="font-semibold">
            AI Front Desk
          </Link>
          <Suspense fallback={null}>
            <AccountMenu />
          </Suspense>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-6">{children}</main>
    </div>
  );
}

async function AccountMenu() {
  const user = await requireUser();
  return (
    <div className="flex items-center gap-4 text-sm">
      <span className="text-zinc-500">{user.email}</span>
      <SignOutButton />
    </div>
  );
}
