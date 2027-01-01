import {
  configUrl,
  embedUrl,
  parseWidgetConfig,
  readScriptConfig,
  type ScriptConfig,
  type WidgetConfig,
} from "./script-config";

/**
 * widget.js: the one file a business adds to its website. Built by esbuild into
 * public/widget.js (`pnpm build:widget`). It runs on *their* page, so it:
 *
 * - touches as little as possible: one <div>, with everything inside a shadow root so the
 *   site's CSS can't restyle the launcher and ours can't leak into the site;
 * - holds no conversation data: the chat runs in an iframe on our origin, which the host
 *   page's scripts can't read (same-origin policy);
 * - asks the server first whether this site may show the widget (CORS-checked), and stays
 *   invisible if not. The server-side guarantee is the embed page's CSP frame-ancestors.
 *
 * No dependencies and no framework: it loads on every page of the site, so it stays tiny.
 */

const HOST_ID = "ai-front-desk-widget";
/** Remembers, per tab, whether the visitor left the chat open (so it stays open across pages). */
const OPEN_KEY = "ai-front-desk:open";

const CHAT_ICON =
  '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2z"/></svg>';
const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>';

/**
 * The owner's brand color and text color arrive as CSS custom properties set on the host
 * element (validated "#rrggbb" values, see parseWidgetConfig), so the stylesheet itself
 * never contains data from the network.
 */
const STYLES = `
  :host { all: initial; }
  .launcher {
    position: fixed; right: 20px; bottom: 20px; z-index: 2147483647;
    width: 56px; height: 56px; border: 0; border-radius: 50%; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    background: var(--afd-color); color: var(--afd-text); box-shadow: 0 6px 20px rgba(0,0,0,.25);
  }
  .launcher:focus-visible { outline: 3px solid #60a5fa; outline-offset: 2px; }
  .panel {
    position: fixed; right: 20px; bottom: 88px; z-index: 2147483647;
    width: 380px; height: 600px; max-width: calc(100vw - 40px); max-height: calc(100vh - 108px);
    border: 0; border-radius: 16px; overflow: hidden; background: #fff;
    box-shadow: 0 12px 40px rgba(0,0,0,.25);
  }
  .panel[hidden] { display: none; }
  .panel iframe { width: 100%; height: 100%; border: 0; display: block; }
  .left .launcher, .left .panel { right: auto; left: 20px; }
  @media (max-width: 480px) {
    .panel, .left .panel { right: 8px; left: 8px; bottom: 84px; width: auto; max-width: none; }
  }
`;

async function start() {
  const config = readScriptConfig(document.currentScript as HTMLScriptElement | null);
  if (!config) {
    console.warn('AI Front Desk: add data-key="pk_…" to the widget\'s <script> tag.');
    return;
  }
  if (document.getElementById(HOST_ID)) return; // the script was included twice

  let widget: WidgetConfig;
  try {
    const response = await fetch(configUrl(config), { credentials: "omit" });
    if (response.status === 429) {
      console.warn("AI Front Desk: too many requests from this browser; try again in a minute.");
      return;
    }
    if (!response.ok) throw new Error(String(response.status));
    widget = parseWidgetConfig(await response.json());
  } catch {
    // A site that isn't on the allowlist gets no CORS headers, so this fails without details.
    console.warn(
      `AI Front Desk: this website (${location.origin}) isn't allowed to show this chat. Add it under "Allowed websites" in the business's settings.`,
    );
    return;
  }

  // A script in <head> without async/defer can finish before <body> exists.
  if (document.body) mount(config, widget);
  else document.addEventListener("DOMContentLoaded", () => mount(config, widget));
}

function mount(config: ScriptConfig, widget: WidgetConfig) {
  const businessName = widget.name;
  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.setProperty("--afd-color", widget.color);
  host.style.setProperty("--afd-text", widget.textColor);
  // The shadow root isolates *styles*. It isn't a security boundary (the host page's own
  // scripts control the page either way), so it's "open"; the iframe is the boundary.
  const root = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = STYLES;

  // Everything sits in one wrapper whose class picks the corner (.left / .right).
  const wrapper = document.createElement("div");
  wrapper.className = widget.position;

  const panel = document.createElement("div");
  panel.className = "panel";
  panel.hidden = true;

  const launcher = document.createElement("button");
  launcher.type = "button";
  launcher.className = "launcher";

  let iframe: HTMLIFrameElement | null = null;

  function setOpen(open: boolean) {
    // The iframe (and the chat page) loads only when first opened: no cost for visitors
    // who never click.
    if (open && !iframe) {
      iframe = document.createElement("iframe");
      iframe.src = embedUrl(config);
      iframe.title = `Chat with ${businessName}`;
      iframe.allow = "clipboard-write";
      panel.appendChild(iframe);
    }
    panel.hidden = !open;
    launcher.innerHTML = open ? CLOSE_ICON : CHAT_ICON;
    launcher.setAttribute("aria-label", open ? "Close chat" : `Chat with ${businessName}`);
    launcher.setAttribute("aria-expanded", String(open));
    try {
      sessionStorage.setItem(OPEN_KEY, open ? "1" : "0");
    } catch {
      // Storage can be disabled; the widget still works, it just won't remember.
    }
  }

  launcher.addEventListener("click", () => setOpen(panel.hidden));
  wrapper.append(panel, launcher);
  root.append(style, wrapper);
  document.body.appendChild(host);

  let wasOpen = false;
  try {
    wasOpen = sessionStorage.getItem(OPEN_KEY) === "1";
  } catch {
    // See above.
  }
  setOpen(wasOpen);
}

// document.currentScript is only set while the script first runs, so read it right away.
void start();
