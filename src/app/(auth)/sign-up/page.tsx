import type { Metadata } from "next";
import { AuthForm } from "../auth-form";

export const metadata: Metadata = { title: "Create account · AI Front Desk" };

export default function SignUpPage() {
  return <AuthForm mode="sign-up" />;
}
