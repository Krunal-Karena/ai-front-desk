import { describe, expect, it } from "vitest";
import { configUrl, embedUrl, parseWidgetConfig, readScriptConfig } from "./script-config";

const KEY = "pk_abcdefghijklmnopqrstuvwx";

describe("readScriptConfig", () => {
  it("takes the key from data-key and the app's origin from the script's src", () => {
    const config = readScriptConfig({
      src: "https://app.example/widget.js?v=2",
      dataset: { key: KEY },
    });
    expect(config).toEqual({ key: KEY, appOrigin: "https://app.example" });
    expect(configUrl(config!)).toBe(`https://app.example/api/widget/config?key=${KEY}`);
    expect(embedUrl(config!)).toBe(`https://app.example/embed/${KEY}`);
  });

  it("refuses a missing or malformed key, or an odd src", () => {
    expect(readScriptConfig(null)).toBeNull();
    expect(readScriptConfig({ src: "https://app.example/widget.js", dataset: {} })).toBeNull();
    expect(
      readScriptConfig({ src: "https://app.example/widget.js", dataset: { key: "pk_short" } }),
    ).toBeNull();
    expect(readScriptConfig({ src: "data:text/javascript,1", dataset: { key: KEY } })).toBeNull();
    expect(readScriptConfig({ src: "", dataset: { key: KEY } })).toBeNull();
  });
});

describe("parseWidgetConfig", () => {
  it("reads the server's answer and picks a readable text color", () => {
    expect(parseWidgetConfig({ name: "Maple Dental", color: "#facc15", position: "left" })).toEqual(
      {
        name: "Maple Dental",
        color: "#facc15",
        textColor: "#000000",
        position: "left",
      },
    );
  });

  it("falls back to safe defaults for missing or bad values", () => {
    expect(
      parseWidgetConfig({ name: 42, color: "red; background:url(https://x)", position: "top" }),
    ).toEqual({ name: "Chat", color: "#18181b", textColor: "#ffffff", position: "right" });
    expect(parseWidgetConfig(null).name).toBe("Chat");
  });
});
