import "server-only";
import { and, asc, eq, gt, gte, lt } from "drizzle-orm";
import { db } from "./client";
import { appointments, type Appointment } from "./schema";

/**
 * Appointment storage, always scoped by business. Called by the calendar tools, which take
 * the business and conversation from the server's ToolContext, never from the model.
 */

/** Appointments of this business that overlap [from, to). */
export function listAppointments(businessId: string, from: Date, to: Date): Promise<Appointment[]> {
  return db
    .select()
    .from(appointments)
    .where(
      and(
        eq(appointments.businessId, businessId),
        lt(appointments.startsAt, to),
        gt(appointments.endsAt, from),
      ),
    )
    .orderBy(asc(appointments.startsAt));
}

/** The inbox's booking list: appointments that haven't ended yet, soonest first. */
export function listUpcomingAppointments(
  businessId: string,
  now: Date,
  limit = 50,
): Promise<Appointment[]> {
  return db
    .select()
    .from(appointments)
    .where(and(eq(appointments.businessId, businessId), gte(appointments.endsAt, now)))
    .orderBy(asc(appointments.startsAt))
    .limit(limit);
}

/** This conversation's booking at exactly this time, if it already made one. */
export async function findConversationAppointment(
  businessId: string,
  conversationId: string,
  startsAt: Date,
): Promise<Appointment | null> {
  const [row] = await db
    .select()
    .from(appointments)
    .where(
      and(
        eq(appointments.businessId, businessId),
        eq(appointments.conversationId, conversationId),
        eq(appointments.startsAt, startsAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

export type NewAppointment = {
  conversationId: string | null;
  startsAt: Date;
  endsAt: Date;
  name: string;
  phone: string | null;
  email: string | null;
  service: string | null;
};

export type CreateAppointmentResult =
  | { ok: true; appointment: Appointment }
  /** Another booking overlaps (possibly one inserted a moment ago by someone else). */
  | { ok: false; error: "taken" };

/**
 * Inserts the booking. The database's exclusion constraint is the real double-booking
 * check: if a concurrent request took an overlapping slot first, this insert fails with
 * 23P01 and we report "taken" instead of crashing.
 */
export async function createAppointment(
  businessId: string,
  input: NewAppointment,
): Promise<CreateAppointmentResult> {
  try {
    const [appointment] = await db
      .insert(appointments)
      .values({ businessId, ...input })
      .returning();
    return { ok: true, appointment: appointment! };
  } catch (error) {
    if (hasPgErrorCode(error, EXCLUSION_VIOLATION)) return { ok: false, error: "taken" };
    throw error;
  }
}

/** Postgres error 23P01 = exclusion_violation. */
const EXCLUSION_VIOLATION = "23P01";

/** True if the error, or one it wraps (Drizzle puts the driver's error in `cause`), has this code. */
function hasPgErrorCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  while (typeof current === "object" && current !== null) {
    if ("code" in current && current.code === code) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}
