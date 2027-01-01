/**
 * How the widget looks: the owner's choices (brand color, greeting, corner) and the rules
 * for showing them. Dependency-free on purpose: the dashboard form, the embed page *and*
 * widget.js (which runs on the business's site and must stay tiny) all import it.
 */

export const WIDGET_POSITIONS = ["right", "left"] as const;
export type WidgetPosition = (typeof WIDGET_POSITIONS)[number];

/** Near-black, the launcher's color before 6.2. */
export const DEFAULT_WIDGET_COLOR = "#18181b";
export const MAX_GREETING_CHARS = 300;

/**
 * "#rrggbb" only. The color ends up inside CSS (the launcher's styles, inline styles in
 * the iframe), so anything looser could smuggle in extra CSS; this is checked on save and
 * again in widget.js before use.
 */
export const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR_PATTERN.test(value);
}

/** The greeting shown before the first message when the owner hasn't written one. */
export function defaultGreeting(businessName: string): string {
  return `Hi! Ask me about ${businessName}: services, prices, opening hours, or booking an appointment.`;
}

/**
 * White or black text, whichever is easier to read on `background` ("#rrggbb").
 * Uses WCAG relative luminance: channels are converted from sRGB to linear light, weighted
 * by how sensitive the eye is to each (green most, blue least), and the contrast ratio
 * (L1 + 0.05) / (L2 + 0.05) is compared for both candidates.
 */
export function readableTextColor(background: string): "#ffffff" | "#000000" {
  const luminance = relativeLuminance(background);
  const contrastWithWhite = 1.05 / (luminance + 0.05);
  const contrastWithBlack = (luminance + 0.05) / 0.05;
  return contrastWithWhite >= contrastWithBlack ? "#ffffff" : "#000000";
}

function relativeLuminance(hex: string): number {
  const channel = (offset: number) => {
    const srgb = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
