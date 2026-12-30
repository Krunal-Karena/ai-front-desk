import "server-only";
import { z } from "zod";
import type { Weekday } from "@/lib/business/settings";
import { CALENDAR } from "@/lib/calendar/config";
import {
  dateProblem,
  freeSlots,
  localToday,
  rangeForDates,
  type CalendarRules,
} from "@/lib/calendar/slots";
import {
  addDays,
  daysBetween,
  DATE_PATTERN,
  instantToZoned,
  TIME_PATTERN,
  weekdayOf,
  zonedToInstant,
} from "@/lib/calendar/time";
import {
  createAppointment,
  findConversationAppointment,
  listAppointments,
} from "@/lib/db/appointments";
import type { Appointment } from "@/lib/db/schema";
import { defineTool, ToolError, type ChatTool, type ToolContext } from "./types";

/**
 * The mock calendar: free slots come from the business's opening hours, its appointment
 * length and the bookings already in the `appointments` table. A real calendar (Google,
 * Calendly) would replace the data source, not these tools' contract with the model.
 *
 * The server enforces every rule (hours, notice, horizon, overlaps). The model's belief
 * that a time is free counts for nothing: booking re-computes the free slots itself, and
 * the database's exclusion constraint catches the last race.
 */

/** Spelled out for the model: models are unreliable at working out weekdays from dates. */
const WEEKDAY_NAMES: Record<Weekday, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const dateField = z
  .string()
  .regex(DATE_PATTERN, { error: "Use YYYY-MM-DD" })
  .describe(
    "A date at the business, YYYY-MM-DD (use the current date given in the instructions to resolve 'tomorrow', 'next Monday', ...).",
  );

export const checkAvailabilityInput = z.object({
  date: dateField,
  days: z
    .int()
    .min(1)
    .max(CALENDAR.maxDaysPerCheck)
    .default(1)
    .describe(`How many days to check, starting at date (1-${CALENDAR.maxDaysPerCheck}).`),
});

const phonePattern = /^\+?[\d\s().-]{7,20}$/;

export const bookAppointmentInput = z
  .object({
    date: dateField,
    time: z
      .string()
      .regex(TIME_PATTERN, { error: "Use HH:MM, 24-hour" })
      .describe(
        "Start time at the business, HH:MM 24-hour, exactly as check_availability listed it.",
      ),
    name: z.string().trim().min(2).max(100).describe("The visitor's full name."),
    phone: z
      .string()
      .trim()
      .regex(phonePattern, { error: "Not a valid phone number" })
      .optional()
      .describe("The visitor's phone number. A phone number or an email is required."),
    email: z
      .email({ error: "Not a valid email address" })
      .optional()
      .describe("The visitor's email address. A phone number or an email is required."),
    service: z
      .string()
      .trim()
      .max(60)
      .optional()
      .describe(
        "Short visit type, e.g. 'cleaning' or 'haircut'. Never health details or symptoms.",
      ),
  })
  .refine((input) => input.phone || input.email, {
    error: "Give a phone number or an email so the business can reach the visitor",
    path: ["phone"],
  });

export function calendarTools(business: CalendarRules): ChatTool[] {
  return [checkAvailabilityTool(business), bookAppointmentTool(business)];
}

export function checkAvailabilityTool(business: CalendarRules) {
  return defineTool({
    name: "check_availability",
    description:
      "Lists free appointment start times at the business for one or more days. Use it whenever the visitor asks about availability or wants to book, before suggesting any time. Never guess availability. Times are local to the business.",
    inputSchema: checkAvailabilityInput,
    statusLabel: "Checking availability…",
    execute: async ({ date, days }, context) => {
      const problem = dateProblem(date, context.now, business.timezone);
      if (problem) throw new ToolError(problem);

      // Don't look past the booking horizon.
      const lastAllowed = addDays(localToday(context.now, business.timezone), CALENDAR.horizonDays);
      const count = Math.min(days, daysBetween(date, lastAllowed) + 1);
      const busy = await busyRanges(context, date, count, business.timezone);
      const dates = Array.from({ length: count }, (_, i) => addDays(date, i));

      return {
        timezone: business.timezone,
        appointmentMinutes: business.appointmentMinutes,
        days: dates.map((day) => ({
          date: day,
          weekday: WEEKDAY_NAMES[weekdayOf(day)],
          freeTimes: freeSlots(business, day, busy, context.now).map((slot) => slot.time),
        })),
      };
    },
  });
}

export function bookAppointmentTool(business: CalendarRules) {
  return defineTool({
    name: "book_appointment",
    description:
      "Books an appointment at a free time from check_availability. Only call it after the visitor has given their name and a phone number or email, and has confirmed the date and time. Tell the visitor it's booked only if this succeeds.",
    inputSchema: bookAppointmentInput,
    statusLabel: "Booking your appointment…",
    execute: async (input, context) => {
      const problem = dateProblem(input.date, context.now, business.timezone);
      if (problem) throw new ToolError(problem);

      // Asked twice in one chat (models do repeat calls): return the same booking.
      const startsAt = zonedToInstant(input.date, input.time, business.timezone);
      const existing = await findConversationAppointment(
        context.businessId,
        context.conversationId,
        startsAt,
      );
      if (existing) return confirmation(existing, business, true);

      // Re-check the slot ourselves: it must be one we'd offer right now.
      const busy = await busyRanges(context, input.date, 1, business.timezone);
      const slots = freeSlots(business, input.date, busy, context.now);
      const slot = slots.find((candidate) => candidate.time === input.time);
      if (!slot) {
        throw new ToolError(
          `${input.time} on ${describeDay(input.date)} isn't available. ${freeTimesLine(slots)}`,
        );
      }

      const created = await createAppointment(context.businessId, {
        conversationId: context.conversationId,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        name: input.name,
        phone: input.phone ?? null,
        email: input.email ?? null,
        service: input.service || null,
      });
      if (!created.ok) {
        // Someone else booked an overlapping time between our check and our insert.
        const fresh = freeSlots(
          business,
          input.date,
          await busyRanges(context, input.date, 1, business.timezone),
          context.now,
        );
        throw new ToolError(`That time was just booked by someone else. ${freeTimesLine(fresh)}`);
      }
      return confirmation(created.appointment, business, false);
    },
  });
}

function busyRanges(context: ToolContext, date: string, days: number, timezone: string) {
  const range = rangeForDates(date, days, timezone);
  return listAppointments(context.businessId, range.startsAt, range.endsAt);
}

function describeDay(date: string): string {
  return `${WEEKDAY_NAMES[weekdayOf(date)]} ${date}`;
}

function freeTimesLine(slots: { time: string }[]): string {
  return slots.length
    ? `Free times that day: ${slots.map((slot) => slot.time).join(", ")}.`
    : "There are no free times left that day.";
}

/** What the model needs to confirm the booking to the visitor (and nothing internal). */
function confirmation(appointment: Appointment, business: CalendarRules, alreadyBooked: boolean) {
  const start = instantToZoned(appointment.startsAt, business.timezone);
  return {
    booked: true,
    alreadyBooked,
    // Something short the visitor can quote to the staff.
    reference: appointment.id.slice(0, 8).toUpperCase(),
    date: start.date,
    weekday: WEEKDAY_NAMES[start.weekday],
    startTime: start.time,
    endTime: instantToZoned(appointment.endsAt, business.timezone).time,
    timezone: business.timezone,
    name: appointment.name,
    service: appointment.service,
  };
}
