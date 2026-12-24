import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getCurrentUser } from "@/lib/auth/session";

/**
 * Sign-in/up pages: already signed-in users go straight to the dashboard.
 *
 * This uses the real (DB-validated) session check, not the proxy's cookie-exists
 * check. With an expired cookie, a proxy redirect here would bounce between
 * /sign-in and /dashboard forever.
 */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <Suspense fallback={null}>
        <RedirectIfSignedIn />
      </Suspense>
      {children}
    </>
  );
}

async function RedirectIfSignedIn() {
  if (await getCurrentUser()) redirect("/dashboard");
  return null;
}
