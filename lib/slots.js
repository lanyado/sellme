// When a slot draft may go out without the user: their scheduling consent, their bookable hours, and no clash.
// Everything here only ever says no or yes for a draft that names one exact time; anything vaguer waits for the user.

const MIN = 60_000;
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MAX_SLOT_MIN = 4 * 60;
const CALL_MIN = 60; // A role's next_call has no end, so assume an hour.

export const SCHEDULING_MODES = ["ask", "rules"];

export const validTimezone = (tz) => {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** The time zone a slot is read in: its own, then the one set for availability, then the profile's. */
export function slotTimezone(state, slot) {
  const tz = slot?.timezone ?? state.availability?.timezone ?? state.profile?.location?.timezone;
  return validTimezone(tz) ? tz : null;
}

/** The zone's short name right now, as a message should write it and textMatchesSlot accepts it: "GMT+1", "EST". */
export function zoneLabel(tz, at = new Date()) {
  if (!validTimezone(tz)) return null;
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? tz;
}

/** The label, and the one after the clocks next change if that's soon: "EST", or "EST, and EDT from March 14". */
export function zoneLabels(tz, at = new Date(), days = 60) {
  const label = zoneLabel(tz, at);
  for (let i = 1; label && i <= days; i++) {
    const then = new Date(at.getTime() + i * 24 * 60 * MIN);
    if (zoneLabel(tz, then) !== label) return `${label}, and ${zoneLabel(tz, then)} from ${new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "long", day: "numeric" }).format(then)}`;
  }
  return label;
}

/** Wall-clock parts of an instant in a zone. */
export function local(iso, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", weekday: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  const [y, m, d] = [Number(parts.year), Number(parts.month), Number(parts.day)];
  return { day: parts.weekday.toLowerCase().slice(0, 3), y, m, d, min: (Number(parts.hour) % 24) * 60 + Number(parts.minute), date: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
}

const zoneNames = (iso, tz) => {
  // "America/New_York" is also written "New York time".
  const names = new Set([tz.toLowerCase(), `${tz.split("/").at(-1).replace(/_/g, " ").toLowerCase()} time`]);
  for (const style of ["short", "shortGeneric", "long", "longGeneric"]) {
    try {
      const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: style }).formatToParts(new Date(iso)).find((p) => p.type === "timeZoneName")?.value;
      if (name) names.add(name.toLowerCase());
    } catch {
      // shortGeneric is missing on older runtimes.
    }
  }
  return names;
};

const AMPM = /\b(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?\s?m\b\.?/gi;
const H24 = /\b([01]?\d|2[0-3])[:h]([0-5]\d)\b/gi;
const WEEKDAY = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\b\.?/gi;
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const MONTH_DAY = new RegExp(String.raw`\b${MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?\b`, "gi");
const DAY_MONTH = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}(?![a-z])`, "gi");
const ISO_DAY = /\b(\d{4})-(\d{2})-(\d{2})/g;
const YEAR = /\b(20\d\d)\b/g;
// Dates that read two ways (3/12), relative words and zones we can't check: the user reads those.
const UNCLEAR = /\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b|\b(?:today|tonight|tomorrow|next week|this (?:morning|afternoon|evening|week)|noon|midnight)\b/i;
const ZONE = /\b(?:UTC|GMT)(?:\s?[+-]\s?\d{1,2}(?::?\d{2})?)?(?![\w+-])|\b(?:ET|PT|CT|MT|[ECMP][SD]T|CES?T|EES?T|WES?T|BST|IST|JST|AE[SD]T|SGT|HKT)\b/gi;
// Any other way to name a zone: "10 AM Pacific", "10am London time", "10am your time".
const OTHER_ZONE = /\b(?:pacific|eastern|central|mountain|(?:east|west) coast)\b|\b(?!(?:the|this|that|a|good|great|same|exact|which|what)\b)[\p{L}'’]+ time\b/iu;
const TIME_THEN_PLACE = /\b\d{1,2}(?:[:.]\d{2})?\s*(?:[aApP]\.?[mM]\b\.?)?\s+(?:in\s+)?(?!(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|I\b|A[Mm]\b|P[Mm]\b))[A-Z]\p{L}+/u;
// Words that offer more than the one time, or say an hour in letters.
const MORE_TIMES = /\b(?:or|any ?time|any (?:other|day|hour|slot)|other times?|whenever|every|each|weekly|daily|earlier|later|before|after|onwards?|until|till|between|either|flexible|all (?:day|week|morning|afternoon|evening)|(?:and|any|whole) (?:the )?(?:day|week|morning|afternoon|evening)|half past|quarter (?:to|past)|o['’]?clock)\b|\b(?:and|at|from|by|to) (?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
const LENGTH = /\b(\d{1,3})[\s-]*(min(?:ute)?s?|hours?|hrs?)\b/gi;

/**
 * Whether the words say exactly the slot and nothing else: every clock time is its start or end, every day or date is
 * its day, and at least its start time and its day are there. Anything it can't read makes it false.
 * @param mustName the slot is in a zone that isn't the user's, so its words have to say which
 */
export function textMatchesSlot(text, slot, tz, { mustName = false } = {}) {
  let t = String(text ?? "").replace(/\b(thank(?:s| you)(?: so much| again)?) for your time\b/gi, "$1");
  const start = local(slot.start, tz);
  const end = local(slot.end, tz);
  const okZones = zoneNames(slot.start, tz);
  let named = false;
  // Its own zone's names come out first, longest first, so "Eastern Time" isn't read as another one.
  for (const z of [...okZones].sort((a, b) => b.length - a.length)) {
    const own = new RegExp(String.raw`(?<![\w/])${z.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\w/+:-])`, "gi");
    t = t.replace(own, () => ((named = true), " "));
  }
  for (const z of t.match(ZONE) ?? []) {
    if (!okZones.has(z.toLowerCase().replace(/\s/g, ""))) return false;
    named = true;
  }
  t = t.replace(ZONE, " ");
  if ((mustName && !named) || OTHER_ZONE.test(t) || TIME_THEN_PLACE.test(t) || MORE_TIMES.test(t)) return false;
  const long = (span(slot.start, slot.end).end - span(slot.start, slot.end).start) / MIN;
  for (const [, n, unit] of t.matchAll(LENGTH)) if (Number(n) * (/^h/i.test(unit) ? 60 : 1) !== long) return false;
  t = t.replace(LENGTH, " ");

  const times = [];
  t = t.replace(AMPM, (_, h, m = "00", p) => {
    const hour = Number(h);
    times.push(hour >= 1 && hour <= 12 ? (hour % 12) * 60 + (p.toLowerCase() === "p" ? 720 : 0) + Number(m) : -1);
    return " ";
  });
  t = t.replace(H24, (_, h, m) => {
    times.push(Number(h) * 60 + Number(m));
    return " ";
  });
  if (!times.includes(start.min) || times.some((x) => x !== start.min && x !== end.min)) return false;

  let dayNamed = false;
  for (const [, y, m, d] of t.matchAll(ISO_DAY)) {
    if (`${y}-${m}-${d}` !== start.date) return false;
    dayNamed = true;
  }
  t = t.replace(ISO_DAY, " ");
  if (UNCLEAR.test(t)) return false;
  const month = (name) => MONTHS.indexOf(name.toLowerCase().slice(0, 3)) + 1;
  for (const [, name, d] of t.matchAll(MONTH_DAY)) {
    if (month(name) !== start.m || Number(d) !== start.d) return false;
    dayNamed = true;
  }
  t = t.replace(MONTH_DAY, " ");
  for (const [, d, name] of t.matchAll(DAY_MONTH)) {
    if (month(name) !== start.m || Number(d) !== start.d) return false;
    dayNamed = true;
  }
  t = t.replace(DAY_MONTH, " ");
  for (const [, w] of t.matchAll(WEEKDAY)) {
    if (w.toLowerCase().slice(0, 3) !== start.day) return false;
    dayNamed = true;
  }
  for (const [, y] of t.matchAll(YEAR)) if (Number(y) !== start.y) return false;
  // A number still there is one nothing above could place: "10 AM works, or 3".
  if (/\d/.test(t.replace(YEAR, " "))) return false;
  return dayNamed;
}

const span = (start, end) => ({ start: new Date(start).getTime(), end: new Date(end).getTime() });

/** What takes the user's time, past and to come: slots offered or booked, holds, and calls on their roles. */
function taken(state, except, at) {
  const out = [];
  for (const q of state.queue ?? []) {
    if (q === except || !q.slot || !["approved", "sent", "sent_by_you"].includes(q.status)) continue;
    out.push({ ...span(q.slot.start, q.slot.end), what: `${q.agent}'s slot (${q.id})` });
  }
  for (const h of state.availability?.holds ?? []) {
    if (h.until && new Date(h.until).getTime() < at) continue;
    if (h.draft && h.draft === except?.id) continue;
    out.push({ ...span(h.start, h.end), what: `a hold for ${h.agent ?? "someone"}` });
  }
  for (const r of state.roles ?? []) {
    if (!r.next_call) continue;
    const s = new Date(r.next_call).getTime();
    if (Number.isFinite(s)) out.push({ start: s, end: s + CALL_MIN * MIN, what: `your ${r.company ?? ""} call`.replace("  ", " ") });
  }
  return out.filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end));
}

/** What's still ahead of that. */
export const busy = (state, except, at = Date.now()) => taken(state, except, at).filter((b) => b.end > at);

/** The first busy time the slot overlaps, keeping the buffer either side, or null. */
export function clash(state, item, at = Date.now()) {
  const s = span(item.slot.start, item.slot.end);
  const gap = (state.availability?.buffer_min ?? 0) * MIN;
  return busy(state, item, at).find((b) => s.start - gap < b.end && b.start < s.end + gap) ?? null;
}

const toMin = (hhmm) => {
  const m = String(hhmm ?? "").match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Inside one of the windows the user said can be booked, start to end on one day. */
export function inWindow(availability, slot, tz) {
  const s = local(slot.start, tz);
  const e = local(slot.end, tz);
  if (s.date !== e.date) return false;
  return (availability?.windows ?? []).some((w) => w.days?.includes(s.day) && toMin(w.start) !== null && s.min >= toMin(w.start) && e.min <= toMin(w.end));
}

const reason = (code, message) => ({ code, message });
const TIME = "Commits your time.";

/**
 * Why this draft can't book or offer a time by itself, as reasons for its card, or [] when it may.
 * "ask" always waits. "rules" goes only for one exact, future time, in their words, inside their windows, clear of
 * everything else that day, and under their daily cap. Anything else, including "free" until SELLME can read their
 * calendar, is read as "rules".
 */
export function schedulingRefusal(state, item, at = Date.now()) {
  const mode = state.consent?.scheduling?.mode ?? "ask";
  const slot = item.kind === "slot" ? item.slot : null;
  const valid = slot && Number.isFinite(Date.parse(slot.start)) && Number.isFinite(Date.parse(slot.end));
  const tz = valid ? slotTimezone(state, slot) : null;
  const hit = valid && tz ? clash(state, item, at) : null;
  const clashReason = hit ? [reason("clash", `Overlaps ${hit.what}.`)] : [];
  if (mode === "ask") return [reason("scheduling", TIME), ...clashReason];
  if (!valid) return [reason("scheduling", `${TIME} It isn't one exact time I can check.`)];
  const s = span(slot.start, slot.end);
  if (!(s.end > s.start) || s.end - s.start > MAX_SLOT_MIN * MIN) return [reason("scheduling", `${TIME} The time it's for doesn't look like one call.`)];
  if (s.start <= at) return [reason("scheduling", "That time has already passed.")];
  if (!tz) return [reason("scheduling", `${TIME} Set your time zone first: sellme availability timezone <Area/City>.`)];
  // Their hours are kept in their own zone. The slot's zone only says how its words are read.
  const mine = slotTimezone(state, null) ?? tz;
  const abroad = zoneLabel(mine, new Date(slot.start)) !== zoneLabel(tz, new Date(slot.start));
  if (!textMatchesSlot(item.text, slot, tz, { mustName: abroad })) return [reason("slot_mismatch", `${TIME} Its words don't say exactly the time it's for.`)];
  if (!inWindow(state.availability, slot, mine)) return [reason("outside_hours", `${TIME} It's outside the times you said I can book.`)];
  if (hit) return clashReason;
  const day = local(slot.start, mine).date;
  const max = state.availability?.max_per_day;
  const that = taken(state, item, at).filter((b) => local(new Date(b.start).toISOString(), mine).date === day).length; // A call that's over still counts.
  if (Number.isFinite(max) && that >= max) return [reason("day_full", `${TIME} You already have ${that} that day.`)];
  return [];
}

/** "mon-fri", "weekdays", "mon,wed,fri", "sat-sun" into day keys. */
export function parseDays(text) {
  const t = String(text ?? "").toLowerCase().trim();
  if (t === "weekdays") return ["mon", "tue", "wed", "thu", "fri"];
  if (t === "weekends") return ["sat", "sun"];
  const out = [];
  for (const part of t.split(",").map((p) => p.trim()).filter(Boolean)) {
    const [a, b] = part.split("-").map((d) => DAYS.indexOf(d.slice(0, 3)));
    if (a < 0 || (b !== undefined && b < 0)) return null;
    if (b === undefined) out.push(DAYS[a]);
    else for (let i = a; ; i = (i + 1) % 7) {
      out.push(DAYS[i]);
      if (i === b) break;
    }
  }
  return out.length ? [...new Set(out)] : null;
}

export const parseHours = (text) => {
  const [start, end] = String(text ?? "").split("-").map((x) => x.trim());
  return toMin(start) !== null && toMin(end) !== null && toMin(start) < toMin(end) ? { start, end } : null;
};
