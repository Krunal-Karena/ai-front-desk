"use client";

import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth/client";

export function SignOutButton() {
  const router = useRouter();

  async function signOut() {
    // Deletes the session row and clears the cookie.
    await authClient.signOut();
    router.push("/sign-in");
    router.refresh();
  }

  return (
    <button onClick={signOut} className="text-sm underline">
      Sign out
    </button>
  );
}
