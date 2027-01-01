/**
 * Reads the widget's settings from its own <script> tag:
 *
 *   <script src="https://app.example/widget.js" data-key="pk_…" async></script>
 *
 * The app's address comes from the script's own src, so the same file works on localhost,
 * preview deployments and production without a build per environment. Pure: unit-tested.
 */

const KEY_PATTERN = /^pk_[A-Za-z0-9_-]{24}$/;

export type ScriptConfig = { key: string; appOrigin: string };

export function readScriptConfig(
  script: { src: string; dataset: DOMStringMap } | null,
): ScriptConfig | null {
  if (!script?.src) return null;
  const key = script.dataset.key ?? "";
  if (!KEY_PATTERN.test(key)) return null;
  let url: URL;
  try {
    url = new URL(script.src);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return { key, appOrigin: url.origin };
}

export function configUrl({ key, appOrigin }: ScriptConfig): string {
  return `${appOrigin}/api/widget/config?key=${encodeURIComponent(key)}`;
}

export function embedUrl({ key, appOrigin }: ScriptConfig): string {
  return `${appOrigin}/embed/${encodeURIComponent(key)}`;
}
