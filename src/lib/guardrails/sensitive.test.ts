import { describe, expect, it } from "vitest";
import { REDACTED } from "./redact";
import {
  HEALTH_REDACTED,
  redactForStorage,
  redactHealth,
  screenVisitorMessage,
  sensitiveModelNote,
  sensitiveNotice,
} from "./sensitive";

describe("redactHealth", () => {
  const visitor = { aboutWriterOnly: true };

  it("removes sentences where visitors describe their own health", () => {
    expect(redactHealth("My tooth hurts a lot. Can I come in Monday?", visitor)).toBe(
      `${HEALTH_REDACTED} Can I come in Monday?`,
    );
    expect(redactHealth("I'm pregnant, is an x-ray okay?\nAlso, do you take Aetna?", visitor)).toBe(
      `${HEALTH_REDACTED}\nAlso, do you take Aetna?`,
    );
    expect(redactHealth("I was diagnosed with diabetes last year!", visitor)).toBe(HEALTH_REDACTED);
  });

  it("keeps questions about services and other ordinary messages", () => {
    for (const text of [
      "Does teeth whitening hurt?",
      "Do you treat patients with diabetes?",
      "I'd like to book a cleaning for my son.",
      "I'm allergic to peanuts, which dishes are nut-free?",
      "Can I get a haircut on Saturday?",
    ]) {
      expect(redactHealth(text, visitor)).toBe(text);
    }
  });

  it("without the first-person rule, removes any health mention (model-written text)", () => {
    expect(
      redactHealth("Visitor has a toothache. Wants a call back.", { aboutWriterOnly: false }),
    ).toBe(`${HEALTH_REDACTED} Wants a call back.`);
  });
});

describe("screenVisitorMessage", () => {
  it("passes clean messages through untouched", () => {
    expect(screenVisitorMessage("Are you open Saturday?")).toEqual({
      kinds: [],
      forModel: "Are you open Saturday?",
      forStorage: "Are you open Saturday?",
    });
  });

  it("hides numbers from the model and from storage", () => {
    const screened = screenVisitorMessage("My card is 4111 1111 1111 1111, can I prepay?");
    expect(screened.kinds).toEqual(["number"]);
    expect(screened.forModel).toBe(`My card is ${REDACTED}, can I prepay?`);
    expect(screened.forStorage).toBe(screened.forModel);
  });

  it("lets the model see health details (emergencies) but never stores them", () => {
    const screened = screenVisitorMessage("I have chest pain right now. Help!");
    expect(screened.kinds).toEqual(["health"]);
    expect(screened.forModel).toBe("I have chest pain right now. Help!");
    expect(screened.forStorage).toBe(`${HEALTH_REDACTED} Help!`);
  });

  it("reports both kinds", () => {
    const screened = screenVisitorMessage("My SSN is 123-45-6789. I take insulin.");
    expect(screened.kinds).toEqual(["number", "health"]);
    expect(screened.forStorage).toBe(`My SSN is ${REDACTED}. ${HEALTH_REDACTED}`);
  });
});

describe("redactForStorage", () => {
  it("removes numbers and health details from tool text", () => {
    expect(redactForStorage("Paid with 4111111111111111. Has a fever.")).toBe(
      `Paid with ${REDACTED}. ${HEALTH_REDACTED}`,
    );
    expect(redactForStorage("cleaning")).toBe("cleaning");
  });
});

describe("notices", () => {
  it("gives one gentle sentence per kind", () => {
    expect(sensitiveNotice(["health"])).toMatch(/^Just a note: please don't share health details/);
    expect(sensitiveNotice(["number", "health"]).split(". ").length).toBeGreaterThan(2);
  });

  it("tells the model not to repeat the reminder or the details", () => {
    const note = sensitiveModelNote(["number", "health"]);
    expect(note).toContain("card or social security numbers and health details");
    expect(note).toContain("don't repeat the reminder");
    expect(note).toContain("an emergency still comes first");
  });
});
