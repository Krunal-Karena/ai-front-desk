"use server";

import { refresh } from "next/cache";
import { requireUser } from "@/lib/auth/session";
import { queueIngestion, queueIngestionForOwner } from "@/lib/db/ingestion";
import { addSource, deleteSource, type AddSourceResult } from "@/lib/db/sources";
import { getOwnedBusiness } from "@/lib/db/tenant";
import { runIngestionStep } from "@/lib/ingestion/job";
import { MAX_UPLOAD_BYTES, extractFileText } from "@/lib/sources/extract";
import { faqSourceSchema, sourceUrlSchema } from "@/lib/sources/input";

/**
 * Server Actions for knowledge sources. Like all Server Actions these are public
 * endpoints: each re-checks the session, validates input, and relies on the
 * tenant-scoped helpers for ownership (bound IDs are not trusted).
 */

export type SourceFormState = {
  ok?: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
};

export async function addUrlSourceAction(
  businessId: string,
  _prev: SourceFormState,
  formData: FormData,
): Promise<SourceFormState> {
  const user = await requireUser();

  const parsed = sourceUrlSchema.safeParse(String(formData.get("url") ?? ""));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };

  return finish(await addSource(user.id, businessId, { type: "url", url: parsed.data }), {
    duplicate: "This website is already added.",
  });
}

export async function addFaqSourceAction(
  businessId: string,
  _prev: SourceFormState,
  formData: FormData,
): Promise<SourceFormState> {
  const user = await requireUser();

  const parsed = faqSourceSchema.safeParse({
    title: String(formData.get("title") ?? ""),
    content: String(formData.get("content") ?? ""),
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0])] ??= issue.message;
    return { fieldErrors };
  }

  return finish(await addSource(user.id, businessId, { type: "faq", ...parsed.data }));
}

export async function uploadFileSourceAction(
  businessId: string,
  _prev: SourceFormState,
  formData: FormData,
): Promise<SourceFormState> {
  const user = await requireUser();

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a file to upload." };
  // Check the size *before* reading the file into memory.
  if (file.size > MAX_UPLOAD_BYTES) return { error: "Files can be at most 5 MB." };

  const extracted = await extractFileText(new Uint8Array(await file.arrayBuffer()), file.name);
  if (!extracted.ok) return { error: extracted.error };

  return finish(
    await addSource(user.id, businessId, {
      type: "file",
      fileName: cleanFileName(file.name),
      byteSize: file.size,
      content: extracted.text,
    }),
  );
}

export async function deleteSourceAction(businessId: string, sourceId: string): Promise<void> {
  const user = await requireUser();
  await deleteSource(user.id, businessId, sourceId);
  refresh();
}

/** "Ingest" / "Re-ingest" button. Returns the running job if one already exists. */
export async function startIngestionAction(businessId: string, sourceId: string): Promise<void> {
  const user = await requireUser();
  await queueIngestionForOwner(user.id, businessId, sourceId);
  refresh();
}

/** One ingestion step for this business's jobs, called in a loop by <IngestionRunner>. */
export async function ingestStepAction(businessId: string): Promise<void> {
  const user = await requireUser();
  const business = await getOwnedBusiness(user.id, businessId);
  if (!business) return;
  await runIngestionStep({ businessId: business.id });
  refresh();
}

async function finish(
  result: AddSourceResult,
  messages: { duplicate?: string } = {},
): Promise<SourceFormState> {
  if (!result.ok) {
    return {
      error:
        result.error === "duplicate"
          ? (messages.duplicate ?? "This source is already added.")
          : "Business not found.",
    };
  }
  // New sources start ingesting right away; the page's runner picks the job up.
  await queueIngestion(result.source.businessId, result.source.id);
  refresh(); // re-render the page so the new source shows in the list
  return { ok: true };
}

/** Browsers send just the name, but don't trust it: drop any path, control chars, cap length. */
function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "upload";
  return (
    base
      .replace(/[\u0000-\u001F\u007F]/g, "")
      .trim()
      .slice(0, 200) || "upload"
  );
}
