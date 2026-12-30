import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { requireUser } from "@/lib/auth/session";
import { listUpcomingAppointments } from "@/lib/db/appointments";
import { listHandoffs } from "@/lib/db/conversations";
import { listLeads } from "@/lib/db/leads";
import type { Appointment, Business, Lead } from "@/lib/db/schema";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { BusinessTabs } from "../business-tabs";

export const metadata: Metadata = { title: "Inbox · AI Front Desk" };

/**
 * What the receptionist left for the staff: chats handed off to a person, leads to follow
 * up, and upcoming bookings. Read-only for now; every list is scoped to this business after
 * the ownership check. Times are shown in the business's timezone, not the viewer's.
 */
export default function InboxPage({ params }: PageProps<"/dashboard/businesses/[id]/inbox">) {
  return (
    <>
      <Link href="/dashboard" className="text-sm text-zinc-500 hover:underline">
        ← All businesses
      </Link>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <Inbox params={params} />
      </Suspense>
    </>
  );
}

async function Inbox(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const user = await requireUser();
  const business = await requireOwnedBusiness(user.id, id);
  const [handoffs, leads, bookings] = await Promise.all([
    listHandoffs(business.id),
    listLeads(business.id),
    listUpcomingAppointments(business.id, new Date()),
  ]);
  const when = (date: Date) => formatWhen(date, business.timezone);

  return (
    <>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="inbox" />
      <p className="text-sm text-zinc-500">Times in {business.timezone}.</p>

      <Section title="Asked for a person" count={handoffs.length} empty="No handoffs yet.">
        {handoffs.map((handoff) => (
          <Card key={handoff.conversationId}>
            <Line>
              <span className="font-medium">{handoff.leadName ?? "Anonymous visitor"}</span>
              <Muted>{handoff.requestedAt && when(handoff.requestedAt)}</Muted>
            </Line>
            <p className="text-sm">{handoff.reason}</p>
            <Muted>
              Chat {shortId(handoff.conversationId)} · last active {when(handoff.lastActivityAt)}
              {!handoff.leadName && " · no contact details left"}
            </Muted>
          </Card>
        ))}
      </Section>

      <Section title="Leads" count={leads.length} empty="No leads yet.">
        {leads.map(({ lead, handoffRequestedAt }) => (
          <LeadCard key={lead.id} lead={lead} handedOff={handoffRequestedAt !== null} when={when} />
        ))}
      </Section>

      <Section title="Upcoming bookings" count={bookings.length} empty="No upcoming bookings.">
        {bookings.map((booking) => (
          <BookingCard key={booking.id} booking={booking} business={business} />
        ))}
      </Section>
    </>
  );
}

function LeadCard(props: { lead: Lead; handedOff: boolean; when: (date: Date) => string }) {
  const { lead } = props;
  return (
    <Card>
      <Line>
        <span className="font-medium">{lead.name}</span>
        {props.handedOff && (
          <span className="rounded bg-amber-100 px-1.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            asked for a person
          </span>
        )}
        <Muted>{props.when(lead.updatedAt)}</Muted>
      </Line>
      <p className="text-sm">{lead.intent}</p>
      {lead.preferredTime && <Muted>Prefers: {lead.preferredTime}</Muted>}
      {lead.notes && <p className="text-sm whitespace-pre-wrap text-zinc-600">{lead.notes}</p>}
      <ContactLinks phone={lead.phone} email={lead.email} />
    </Card>
  );
}

function BookingCard(props: { booking: Appointment; business: Business }) {
  const { booking, business } = props;
  const end = new Intl.DateTimeFormat("en-US", {
    timeZone: business.timezone,
    hour: "numeric",
    minute: "2-digit",
  }).format(booking.endsAt);
  return (
    <Card>
      <Line>
        <span className="font-medium">
          {formatWhen(booking.startsAt, business.timezone)} – {end}
        </span>
        <Muted>ref {shortId(booking.id)}</Muted>
      </Line>
      <p className="text-sm">
        {booking.name}
        {booking.service && ` · ${booking.service}`}
      </p>
      <ContactLinks phone={booking.phone} email={booking.email} />
    </Card>
  );
}

function ContactLinks(props: { phone: string | null; email: string | null }) {
  return (
    <p className="flex gap-3 text-sm">
      {props.phone && (
        <a href={`tel:${props.phone.replace(/[^\d+]/g, "")}`} className="underline">
          {props.phone}
        </a>
      )}
      {props.email && (
        <a href={`mailto:${props.email}`} className="underline">
          {props.email}
        </a>
      )}
    </p>
  );
}

function Section(props: { title: string; count: number; empty: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">
        {props.title} <span className="text-sm font-normal text-zinc-500">({props.count})</span>
      </h2>
      {props.count === 0 ? (
        <p className="text-sm text-zinc-500">{props.empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">{props.children}</ul>
      )}
    </section>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      {children}
    </li>
  );
}

function Line({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

function Muted({ children }: { children: ReactNode }) {
  return <span className="text-xs text-zinc-500">{children}</span>;
}

/** The same short reference the visitor was given (first 8 characters of the id). */
function shortId(id: string): string {
  return id.slice(0, 8).toUpperCase();
}

/** "Mon, Jan 4, 10:00 AM" at the business. */
function formatWhen(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}
