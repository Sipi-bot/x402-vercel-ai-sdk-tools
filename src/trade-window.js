/**
 * Turn a Blockchain IQ market brief into a simple "is now a sensible moment
 * to act?" signal for a trading or treasury agent. Pure function, no I/O.
 * This is a scheduling heuristic, not investment advice.
 */

const round = (n, d) => (typeof n === "number" && Number.isFinite(n) ? Number(n.toFixed(d)) : n);

/** Offset in minutes of America/New_York from UTC at a given instant (DST aware). */
function newYorkOffsetMinutes(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** "2026-12-11" + "08:30" (US Eastern) -> Date (UTC). time null -> start of that day ET. */
export function easternToUtc(day, time) {
  const [y, m, d] = String(day).split("-").map(Number);
  const [hh, mm] = time ? String(time).split(":").map(Number) : [0, 0];
  if (![y, m, d, hh, mm].every(Number.isFinite)) return null;
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  const offset = newYorkOffsetMinutes(guess);
  return new Date(guess.getTime() - offset * 60000);
}

/**
 * @param {object} brief the `data` object of /brief: { asOf, coins, events, flags }
 * @param {object} [opts]
 * @param {number} [opts.horizonHours=24] look this far ahead for events
 * @param {number} [opts.bufferHours=2] a top-importance event this close means "wait"
 * @param {1|2|3} [opts.minImportance=3] events at or above this count
 * @param {number} [opts.bigMovePct=5] a 24h move at least this large (abs %) adds caution
 * @param {Date} [opts.now]
 */
export function assessTradeWindow(brief, opts = {}) {
  const { horizonHours = 24, bufferHours = 2, minImportance = 3, bigMovePct = 5, now = new Date() } = opts;
  const reasons = [];
  const events = Array.isArray(brief?.events) ? brief.events : [];
  const coins = Array.isArray(brief?.coins) ? brief.coins : [];

  const upcoming = events
    .filter((e) => Number(e.importance) >= minImportance)
    .map((e) => {
      const at = easternToUtc(e.date, e.time);
      return at ? { ...e, at, hoursUntil: (at.getTime() - now.getTime()) / 3_600_000, timeKnown: Boolean(e.time) } : null;
    })
    .filter((e) => e && e.hoursUntil > -1 && e.hoursUntil <= horizonHours)
    .sort((a, b) => a.at - b.at);

  const next = upcoming[0] || null;
  const imminent = upcoming.filter((e) => e.hoursUntil <= bufferHours);
  const bigMoves = coins.filter((c) => typeof c.change24h === "number" && Math.abs(c.change24h) >= bigMovePct);

  let window = "clear";
  if (imminent.length) {
    window = "wait";
    for (const e of imminent) {
      reasons.push(
        e.hoursUntil < 0
          ? `${e.title} was released ${Math.abs(e.hoursUntil * 60).toFixed(0)} min ago; let prices settle`
          : `${e.title} in ${(e.hoursUntil * 60).toFixed(0)} min (importance ${e.importance})`,
      );
    }
  } else if (upcoming.length) {
    window = "caution";
    reasons.push(`${upcoming.length} event(s) of importance ${minImportance}+ in the next ${horizonHours}h; next: ${next.title} in ${next.hoursUntil.toFixed(1)}h`);
  }
  if (bigMoves.length) {
    if (window === "clear") window = "caution";
    for (const c of bigMoves) reasons.push(`${String(c.symbol).toUpperCase()} moved ${c.change24h > 0 ? "+" : ""}${round(c.change24h, 1)}% in 24h`);
  }
  if (window === "clear") reasons.push(`No importance ${minImportance}+ events in the next ${horizonHours}h and no 24h move of ${bigMovePct}% or more`);

  return {
    window, // "clear" | "caution" | "wait"
    reasons,
    nextEvent: next
      ? { title: next.title, category: next.category ?? null, importance: next.importance, atUtc: next.at.toISOString(), hoursUntil: Number(next.hoursUntil.toFixed(2)), timeKnown: next.timeKnown }
      : null,
    coins: coins.map((c) => ({ symbol: c.symbol, price: round(c.price, c.price >= 1 ? 2 : 4), change24h: round(c.change24h, 2) })),
    flags: Array.isArray(brief?.flags) ? brief.flags : [],
    asOf: brief?.asOf ?? null,
    settings: { horizonHours, bufferHours, minImportance, bigMovePct },
    note: "Scheduling heuristic from Blockchain IQ market data. Not investment advice.",
  };
}
