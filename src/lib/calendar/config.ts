/** Booking rules shared by every business (per-business settings can come later). */
export const CALENDAR = {
  /** No bookings starting sooner than this from now: the staff need some warning. */
  minNoticeMinutes: 60,
  /** How far ahead visitors can book, in days from today (business's local date). */
  horizonDays: 60,
  /** Most days one check_availability call can cover, to keep the tool result short. */
  maxDaysPerCheck: 7,
} as const;
