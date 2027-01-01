/**
 * Reads the widget's settings from its own <script> tag:
 *
 *   <script src="https://app.example/widget.js" data-key="pk_…" async></script>
 *
 * The app's address comes from the script's own src, so the same file works on localhost,
 * preview deployments and production without a build per environment. Pure: unit-tested.
 */

import {
  DEFAULT_WIDGET_COLOR,
  isHexColor,
  readableTextColor,
  type WidgetPosition,
} from "../src/lib/widget/appearance";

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

/** What the loader shows, from GET /api/widget/config. */
export type WidgetConfig = {
  name: string;
  color: string;
  /** White or black, whichever reads better on `color`. */
  textColor: string;
  position: WidgetPosition;
};

/**
 * The config response, checked field by field with safe fallbacks. It comes from our own
 * server, but the color is pasted into CSS, so it's re-checked here rather than trusted:
 * a bad value falls back to the default instead of becoming CSS.
 */
export function parseWidgetConfig(body: unknown): WidgetConfig {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const name = typeof record.name === "string" && record.name ? record.name : "Chat";
  const color = isHexColor(record.color) ? record.color : DEFAULT_WIDGET_COLOR;
  const position: WidgetPosition = record.position === "left" ? "left" : "right";
  return { name, color, textColor: readableTextColor(color), position };
}
