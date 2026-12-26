/** Whole-rupee amounts as returned by the server, e.g. ₹2,100. */
export const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/** India-local short date and time for receipts and history, e.g. "26 Dec · 1:15 pm". */
export function indiaDateTime(iso: string) {
  const date = new Date(iso);
  const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(date);
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).format(date);
  return `${day} · ${time.toLowerCase()}`;
}
