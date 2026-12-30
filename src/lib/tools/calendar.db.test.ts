import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { zonedToInstant } from "@/lib/calendar/time";
import { createAppointment } from "@/lib/db/appointments";
import { db } from "@/lib/db/client";
import { startConversation } from "@/lib/db/conversations";
import { appointments, user, type Business } from "@/lib/db/schema";
import { createBusiness } from "@/lib/db/tenant";
import type { ToolCallPart } from "@/lib/llm/types";
import { calendarTools } from "./calendar";
import { runToolCall, type ToolOutcome } from "./run";
import type { ToolContext } from "./types";

const CHICAGO = "America/Chicago";
// Wednesday 2026-12-30, 09:00 at the business. Next Monday is 2027-01-04.
const NOW = zonedToInstant("2026-12-30", "09:00", CHICAGO);
const MONDAY = "2027-01-04";

async function newBusiness(owner: string): Promise<Business> {
  await db.insert(user).values({ id: owner, name: owner, email: `${owner}@example.com` });
  return createBusiness(owner, {
    name: `${owner}'s clinic`,
    type: "clinic",
    timezone: CHICAGO,
    openingHours: DEFAULT_OPENING_HOURS, // Mon-Fri 09:00-17:00
    appointmentMinutes: 30,
    handoffEmail: null,
    handoffPhone: null,
    allowedOrigins: [],
  });
}

let business: Business;
let context: ToolContext;

beforeEach(async () => {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  business = await newBusiness("alice");
  const conversation = await startConversation(business.id);
  context = { businessId: business.id, conversationId: conversation.id, now: NOW };
});

let ids = 0;
function call(name: string, input: unknown, ctx = context): Promise<ToolOutcome> {
  const part: ToolCallPart = { type: "tool_call", id: `call-${++ids}`, name, input };
  return runToolCall(part, calendarTools(business), ctx);
}

const booking = (input: Record<string, unknown> = {}) => ({
  date: MONDAY,
  time: "10:00",
  name: "Dana Smith",
  phone: "+1 312 555 0199",
  ...input,
});

async function otherConversation(): Promise<ToolContext> {
  const conversation = await startConversation(business.id);
  return { ...context, conversationId: conversation.id };
}

describe("check_availability", () => {
  it("lists free local times per day, with the weekday spelled out", async () => {
    const outcome = await call("check_availability", { date: MONDAY, days: 2 });
    expect(outcome.status).toBe("ok");
    const output = outcome.output as {
      timezone: string;
      days: { date: string; weekday: string; freeTimes: string[] }[];
    };
    expect(output.timezone).toBe(CHICAGO);
    expect(output.days.map((d) => [d.date, d.weekday, d.freeTimes.length])).toEqual([
      ["2027-01-04", "Monday", 16],
      ["2027-01-05", "Tuesday", 16],
    ]);
    expect(output.days[0]!.freeTimes.slice(0, 2)).toEqual(["09:00", "09:30"]);
  });

  it("leaves out booked times", async () => {
    await call("book_appointment", booking());
    const outcome = await call("check_availability", { date: MONDAY });
    const [day] = (outcome.output as { days: { freeTimes: string[] }[] }).days;
    expect(day!.freeTimes).not.toContain("10:00");
    expect(day!.freeTimes).toContain("10:30");
  });

  it("explains a date outside the booking window", async () => {
    const outcome = await call("check_availability", { date: "2026-12-01" });
    expect(outcome.status).toBe("failed");
    expect(outcome.result.content).toContain("in the past");
  });

  it("rejects input that doesn't match the schema", async () => {
    const outcome = await call("check_availability", { date: "next monday", days: 30 });
    expect(outcome.status).toBe("invalid_input");
  });
});

describe("book_appointment", () => {
  it("books the slot at the right instant, for this conversation", async () => {
    const outcome = await call("book_appointment", booking({ service: "cleaning" }));
    expect(outcome.status).toBe("ok");
    expect(outcome.output).toMatchObject({
      booked: true,
      alreadyBooked: false,
      date: MONDAY,
      weekday: "Monday",
      startTime: "10:00",
      endTime: "10:30",
      timezone: CHICAGO,
      name: "Dana Smith",
      service: "cleaning",
    });

    const rows = await db.select().from(appointments);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      businessId: business.id,
      conversationId: context.conversationId,
      phone: "+1 312 555 0199",
      email: null,
    });
    // 10:00 in Chicago in January is 16:00 UTC.
    expect(rows[0]!.startsAt.toISOString()).toBe("2027-01-04T16:00:00.000Z");
    expect(rows[0]!.endsAt.toISOString()).toBe("2027-01-04T16:30:00.000Z");
  });

  it("returns the same booking when the same chat asks twice", async () => {
    const first = await call("book_appointment", booking());
    const second = await call("book_appointment", booking());
    expect(second.status).toBe("ok");
    expect(second.output).toMatchObject({ alreadyBooked: true });
    expect((second.output as { reference: string }).reference).toBe(
      (first.output as { reference: string }).reference,
    );
    expect(await db.select().from(appointments)).toHaveLength(1);
  });

  it("refuses a taken slot and offers the free times", async () => {
    await call("book_appointment", booking());
    const outcome = await call(
      "book_appointment",
      booking({ name: "Lee" }),
      await otherConversation(),
    );
    expect(outcome.status).toBe("failed");
    expect(outcome.result.content).toContain("10:00 on Monday 2027-01-04 isn't available");
    expect(outcome.result.content).toContain("09:30, 10:30");
  });

  it("refuses times the business doesn't offer", async () => {
    const early = await call("book_appointment", booking({ time: "08:00" }));
    expect(early.status).toBe("failed");
    const offGrid = await call("book_appointment", booking({ time: "10:10" }));
    expect(offGrid.status).toBe("failed");
    const sunday = await call("book_appointment", booking({ date: "2027-01-03" }));
    expect(sunday.result.content).toContain("no free times");
    expect(await db.select().from(appointments)).toHaveLength(0);
  });

  it("needs a name and a phone number or email", async () => {
    const outcome = await call("book_appointment", booking({ phone: undefined }));
    expect(outcome.status).toBe("invalid_input");
    expect(outcome.result.content).toContain("phone number or an email");
    const withEmail = await call(
      "book_appointment",
      booking({ phone: undefined, email: "d@x.example" }),
    );
    expect(withEmail.status).toBe("ok");
  });

  it("lets only one of two simultaneous bookings for a slot through", async () => {
    const [a, b] = await Promise.all([
      call("book_appointment", booking({ name: "First" }), await otherConversation()),
      call("book_appointment", booking({ name: "Second" }), await otherConversation()),
    ]);
    expect([a!.status, b!.status].sort()).toEqual(["failed", "ok"]);
    expect(await db.select().from(appointments)).toHaveLength(1);
  });

  it("doesn't let another business's bookings block this one", async () => {
    const other = await newBusiness("bob");
    const otherConversationRow = await startConversation(other.id);
    await runToolCall(
      { type: "tool_call", id: "x", name: "book_appointment", input: booking() },
      calendarTools(other),
      { businessId: other.id, conversationId: otherConversationRow.id, now: NOW },
    );
    const outcome = await call("book_appointment", booking());
    expect(outcome.status).toBe("ok");
    expect(
      await db.select().from(appointments).where(eq(appointments.businessId, business.id)),
    ).toHaveLength(1);
  });
});

describe("the database's no-overlap rule", () => {
  it("rejects an overlapping row even when app code doesn't check", async () => {
    const base = { conversationId: null, name: "A", phone: "5550100", email: null, service: null };
    const first = await createAppointment(business.id, {
      ...base,
      startsAt: new Date("2027-01-04T16:00:00Z"),
      endsAt: new Date("2027-01-04T16:45:00Z"),
    });
    expect(first.ok).toBe(true);
    const overlapping = await createAppointment(business.id, {
      ...base,
      startsAt: new Date("2027-01-04T16:30:00Z"),
      endsAt: new Date("2027-01-04T17:00:00Z"),
    });
    expect(overlapping).toEqual({ ok: false, error: "taken" });
    // Back-to-back is fine: ranges include their start and exclude their end.
    const adjacent = await createAppointment(business.id, {
      ...base,
      startsAt: new Date("2027-01-04T16:45:00Z"),
      endsAt: new Date("2027-01-04T17:15:00Z"),
    });
    expect(adjacent.ok).toBe(true);
  });
});
