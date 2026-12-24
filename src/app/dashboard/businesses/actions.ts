"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { businessSettingsSchema, settingsFromFormData } from "@/lib/business/settings";
import {
  formErrorsFromZod,
  formValuesFromFormData,
  settingsToFormValues,
  type FormErrors,
  type FormValues,
} from "@/lib/business/settings-form";
import { requireUser } from "@/lib/auth/session";
import { createBusiness, updateOwnedBusiness } from "@/lib/db/tenant";

/**
 * Server Actions for business settings.
 *
 * Every Server Action is a public POST endpoint: anyone can call it with any
 * FormData and any arguments, not just our form. So each one re-checks the session,
 * validates input with Zod and goes through the tenant helpers. Nothing is trusted
 * because "it came from our page".
 */

export type SettingsFormState = {
  values?: FormValues;
  errors?: FormErrors;
  message?: string;
  saved?: boolean;
};

export async function createBusinessAction(
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  const user = await requireUser();

  const parsed = businessSettingsSchema.safeParse(settingsFromFormData(formData));
  if (!parsed.success) {
    return {
      values: formValuesFromFormData(formData),
      errors: formErrorsFromZod(parsed.error),
      message: "Please fix the highlighted fields.",
    };
  }

  const business = await createBusiness(user.id, parsed.data);
  redirect(`/dashboard/businesses/${business.id}`);
}

/**
 * `businessId` is bound on the server page (`action.bind(null, id)`), but bound
 * arguments travel through the browser and can be tampered with. Ownership is
 * enforced by updateOwnedBusiness (owner in the SQL WHERE), not by the binding.
 */
export async function updateBusinessAction(
  businessId: string,
  _prev: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  const user = await requireUser();

  const parsed = businessSettingsSchema.safeParse(settingsFromFormData(formData));
  if (!parsed.success) {
    return {
      values: formValuesFromFormData(formData),
      errors: formErrorsFromZod(parsed.error),
      message: "Please fix the highlighted fields.",
    };
  }

  const updated = await updateOwnedBusiness(user.id, businessId, parsed.data);
  if (!updated) return { message: "Business not found." };

  refresh(); // re-render the page so the header shows the new name
  return { values: settingsToFormValues(updated), saved: true, message: "Saved." };
}
