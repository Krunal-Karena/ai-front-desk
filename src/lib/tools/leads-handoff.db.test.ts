import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { createAppointment, listUpcomingAppointments } from "@/lib/db/appointments";
import { db } from "@/lib/db/client";
import { getConversation, listHandoffs, startConversation } from "@/lib/db/conversations";
import { listLeads } from "@/lib/db/leads";
import { leads, user, type Business } from "@/lib/db/schema";
import { createBusiness } from "@/lib/db/tenant";
import { REDACTED } from "@/lib/guardrails/redact";
import { HEALTH_REDACTED } from "@/lib/guardrails/sensitive";
import type { ToolCallPart } from "@/lib/llm/types";
import { handoffTool } from "./handoff";
import { captureLeadTool } from "./leads";
import { runToolCall, type ToolOutcome } from "./run";
import type { ChatTool, ToolContext } from "./types";

const NOW = new Date("2026-12-30T15:00:00Z");

async function newBusiness(owner: string): Promise<Business> {
  await db.insert(user).values({ id: owner, name: owner, email: `${owner}@example.com` });
  return createBusiness(owner, {
    name: `${owner}'s salon`,
    type: "salon",
    timezone: "America/Chicago",
    openingHours: DEFAULT_OPENING_HOURS,
    appointmentMinutes: 30,
    handoffEmail: "front@example.com",
    handoffPhone: "+1 312 555 0100",
    allowedOrigins: [],
  });
}

let business: Business;
let context: ToolContext;

beforeEach(async () => {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  business = await newBusiness("alice");
  context = await contextFor(business);
});

async function contextFor(owner: Business): Promise<ToolContext> {
  const conversation = await startConversation(owner.id);
  return { businessId: owner.id, conversationId: conversation.id, now: NOW };
}

let ids = 0;
function call(name: string, input: unknown, ctx = context, owner = business): Promise<ToolOutcome> {
  const tools: ChatTool[] = [captureLeadTool, handoffTool(owner)];
  const part: ToolCallPart = { type: "tool_call", id: `call-${++ids}`, name, input };
  return runToolCall(part, tools, ctx);
}

const lead = (input: Record<string, unknown> = {}) => ({
  name: "Dana Smith",
  email: "dana@example.com",
  intent: "quote for a bridal party of 6",
  ...input,
});

describe("capture_lead", () => {
  it("stores the structured lead for this conversation", async () => {
    const outcome = await call(
      "capture_lead",
      lead({ phone: "+1 312 555 0199", preferredTime: "weekday mornings" }),
    );
    expect(outcome.status).toBe("ok");
    expect(outcome.output).toMatchObject({
      saved: true,
      name: "Dana Smith",
      followUpBy: "phone +1 312 555 0199 or email dana@example.com",
    });

    const [row] = await db.select().from(leads);
    expect(row).toMatchObject({
      businessId: business.id,
      conversationId: context.conversationId,
      intent: "quote for a bridal party of 6",
      preferredTime: "weekday mornings",
      notes: null,
    });
  });

  it("updates the same lead when called again in the chat", async () => {
    await call("capture_lead", lead());
    await call("capture_lead", lead({ email: "dana.smith@example.com", notes: "prefers texts" }));

    const rows = await db.select().from(leads);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: "dana.smith@example.com", notes: "prefers texts" });
  });

  it("keeps one row when the model sends two calls at once", async () => {
    await Promise.all([call("capture_lead", lead()), call("capture_lead", lead())]);
    expect(await db.select().from(leads)).toHaveLength(1);
  });

  it("redacts card and social security numbers before storing", async () => {
    await call(
      "capture_lead",
      lead({ notes: "card 4111 1111 1111 1111, ssn 123-45-6789, call after 5pm" }),
    );
    const [row] = await db.select().from(leads);
    expect(row!.notes).toBe(`card ${REDACTED}, ssn ${REDACTED}, call after 5pm`);
  });

  it("removes health details the model wrote into the lead", async () => {
    await call("capture_lead", lead({ notes: "Has a bad toothache. Prefers texts." }));
    const [row] = await db.select().from(leads);
    expect(row!.notes).toBe(`${HEALTH_REDACTED} Prefers texts.`);
  });

  it("needs a way to reach the visitor and an intent", async () => {
    const noContact = await call("capture_lead", { name: "Dana Smith", intent: "callback" });
    expect(noContact.status).toBe("invalid_input");
    const noIntent = await call("capture_lead", { name: "Dana Smith", phone: "312 555 0199" });
    expect(noIntent.status).toBe("invalid_input");
    expect(await db.select().from(leads)).toHaveLength(0);
  });

  it("lists leads per business only", async () => {
    await call("capture_lead", lead());
    const bob = await newBusiness("bob");
    await call("capture_lead", lead({ name: "Bo Visitor" }), await contextFor(bob), bob);

    expect((await listLeads(business.id)).map((row) => row.lead.name)).toEqual(["Dana Smith"]);
    expect((await listLeads(bob.id)).map((row) => row.lead.name)).toEqual(["Bo Visitor"]);
  });
});

describe("handoff_to_human", () => {
  it("flags the conversation and returns the staff contact", async () => {
    const outcome = await call("handoff_to_human", { reason: "wants to dispute a bill" });
    expect(outcome.status).toBe("ok");
    expect(outcome.output).toEqual({
      handedOff: true,
      staffPhone: "+1 312 555 0100",
      staffEmail: "front@example.com",
    });

    const conversation = await getConversation(business.id, context.conversationId);
    expect(conversation!.handoffRequestedAt).toEqual(NOW);
    expect(conversation!.handoffReason).toBe("wants to dispute a bill");
  });

  it("keeps the first request time and the latest reason", async () => {
    await call("handoff_to_human", { reason: "asked for a person" });
    const later = { ...context, now: new Date(NOW.getTime() + 60_000) };
    await call("handoff_to_human", { reason: "upset about a cancelled visit" }, later);

    const conversation = await getConversation(business.id, context.conversationId);
    expect(conversation!.handoffRequestedAt).toEqual(NOW);
    expect(conversation!.handoffReason).toBe("upset about a cancelled visit");
  });

  it("redacts sensitive numbers in the reason", async () => {
    await call("handoff_to_human", { reason: "billing question about card 4111111111111111" });
    const conversation = await getConversation(business.id, context.conversationId);
    expect(conversation!.handoffReason).toBe(`billing question about card ${REDACTED}`);
  });

  it("lists handed-off chats per business, with the lead's name when there is one", async () => {
    await call("capture_lead", lead());
    await call("handoff_to_human", { reason: "asked for a person" });
    await contextFor(business); // a chat without a handoff: not listed
    const bob = await newBusiness("bob");
    await call("handoff_to_human", { reason: "bob's visitor" }, await contextFor(bob), bob);

    const rows = await listHandoffs(business.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      conversationId: context.conversationId,
      reason: "asked for a person",
      leadName: "Dana Smith",
    });
  });
});

describe("listUpcomingAppointments", () => {
  it("lists this business's appointments that haven't ended, soonest first", async () => {
    const at = (iso: string, minutes = 30) => ({
      startsAt: new Date(iso),
      endsAt: new Date(new Date(iso).getTime() + minutes * 60_000),
    });
    const book = (businessId: string, iso: string, name: string) =>
      createAppointment(businessId, {
        conversationId: null,
        ...at(iso),
        name,
        phone: "312 555 0199",
        email: null,
        service: null,
      });
    await book(business.id, "2027-01-05T16:00:00Z", "Later");
    await book(business.id, "2027-01-04T16:00:00Z", "Sooner");
    await book(business.id, "2026-12-29T16:00:00Z", "Past");
    const bob = await newBusiness("bob");
    await book(bob.id, "2027-01-04T16:00:00Z", "Bob's visitor");

    const rows = await listUpcomingAppointments(business.id, NOW);
    expect(rows.map((row) => row.name)).toEqual(["Sooner", "Later"]);
  });
});

it("deleting the conversation keeps its lead", async () => {
  await call("capture_lead", lead());
  await db.execute(sql`delete from conversations where id = ${context.conversationId}`);
  const [row] = await db.select().from(leads).where(eq(leads.businessId, business.id));
  expect(row!.conversationId).toBeNull();
});
