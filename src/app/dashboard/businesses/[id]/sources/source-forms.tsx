"use client";

import { useActionState, type ReactNode } from "react";
import type { SourceFormState } from "./actions";

type Action = (state: SourceFormState, formData: FormData) => Promise<SourceFormState>;

/**
 * The three "add a source" forms. After a successful action React resets the
 * (uncontrolled) inputs, which is what we want here: the form is ready for the next one.
 */
export function SourceForms(props: { addUrl: Action; addFaq: Action; uploadFile: Action }) {
  return (
    <div className="grid gap-4">
      <SourceForm
        title="Website"
        hint="We'll read up to 50 pages of this site and keep them up to date when you re-ingest."
        action={props.addUrl}
        submitLabel="Add website"
      >
        {(state) => (
          <Input name="url" placeholder="https://www.example.com" error={state.fieldErrors?.url} />
        )}
      </SourceForm>

      <SourceForm
        title="FAQ or notes"
        hint="Paste questions and answers, policies, prices: anything customers ask about."
        action={props.addFaq}
        submitLabel="Add text"
      >
        {(state) => (
          <>
            <Input
              name="title"
              placeholder="Title, e.g. Common questions"
              error={state.fieldErrors?.title}
            />
            <textarea
              name="content"
              rows={6}
              required
              placeholder={"Q: Do you take walk-ins?\nA: Yes, until 4pm on weekdays."}
              className={inputClass}
            />
            {state.fieldErrors?.content && <FieldError>{state.fieldErrors.content}</FieldError>}
          </>
        )}
      </SourceForm>

      <SourceForm
        title="File"
        hint="PDF, .txt or .md, up to 5 MB. Scanned PDFs (images only) can't be read."
        action={props.uploadFile}
        submitLabel="Upload"
      >
        {() => (
          <input
            type="file"
            name="file"
            required
            accept=".pdf,.txt,.md,.markdown,application/pdf,text/plain,text/markdown"
            className="text-sm"
          />
        )}
      </SourceForm>
    </div>
  );
}

function SourceForm(props: {
  title: string;
  hint: string;
  action: Action;
  submitLabel: string;
  children: (state: SourceFormState) => ReactNode;
}) {
  const [state, formAction, pending] = useActionState(props.action, {});

  return (
    <form
      action={formAction}
      className="flex flex-col gap-2 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800"
    >
      <h3 className="font-medium">{props.title}</h3>
      <p className="text-sm text-zinc-500">{props.hint}</p>
      {props.children(state)}
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {pending ? "Working…" : props.submitLabel}
        </button>
        {state.error && <FieldError>{state.error}</FieldError>}
        {state.ok && !pending && <span className="text-sm text-green-700">Added.</span>}
      </div>
    </form>
  );
}

const inputClass =
  "rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900";

function Input(props: { name: string; placeholder: string; error?: string }) {
  return (
    <>
      <input name={props.name} placeholder={props.placeholder} required className={inputClass} />
      {props.error && <FieldError>{props.error}</FieldError>}
    </>
  );
}

function FieldError({ children }: { children: ReactNode }) {
  return (
    <span role="alert" className="text-sm text-red-600">
      {children}
    </span>
  );
}
