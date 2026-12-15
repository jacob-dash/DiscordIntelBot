// Click-to-view messages: the text is only shown to whoever presses the button, so the bot knows who read it,
// and every reader gets a copy that is marked as theirs.
//
// Two things come out of that:
//   - A person presses once. A relay that mirrors buttons presses again for every reader on its side, with the
//     same account each time: repeated presses from one account are a relay.
//   - If the text turns up somewhere else, its marks say whose copy it was: a short reference code under the
//     text, and a pattern of single and double spaces between the first words (hard to notice on screen,
//     a copy keeps them). A relay can undo spacing, so there is a third mark it cannot: wording. Where the
//     text says "{forms|goes up}", each reader is given one of the choices, and the copy that turns up says
//     which.
import crypto from 'node:crypto';

const BITS = 16;
const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1: codes get read out and typed

const mac = (secret, what) => crypto.createHmac('sha256', secret).update(what).digest();

export function refCode(secret, gateId, userId) {
  const h = mac(secret, `ref ${gateId} ${userId}`);
  return Array.from({ length: 6 }, (_, i) => B32[h[i] & 31]).join('');
}

export const markBits = (secret, gateId, userId) => mac(secret, `mark ${gateId} ${userId}`).readUInt16BE(0);

// The text as stored: single spaces only, so every double space in a copy is a mark.
export const plain = (text) => String(text).replace(/[ \t ]+/g, ' ').trim();

// Doubles the n-th single space when bit n is set (first 16 spaces between words).
export function watermark(text, bits) {
  let n = 0;
  return plain(text).replace(/(\S) (?=\S)/g, (m, before) => {
    if (n >= BITS) return m;
    return (bits >> n++) & 1 ? `${before}  ` : m;
  });
}

// Reads the marks back out of a copy: { bits, count } (count: how many spaces carried a mark, at most 16).
export function readMarks(text) {
  let bits = 0;
  let count = 0;
  for (const m of String(text).matchAll(/\S( +)(?=\S)/g)) {
    if (count >= BITS) break;
    if (m[1].length >= 2) bits |= 1 << count;
    count++;
  }
  return { bits, count };
}

// Wording: "{a|b|c}" in the text is one choice per reader.
const GROUP = /\{([^{}|]+(?:\|[^{}|]+)+)\}/g;
export const groups = (text) => [...String(text).matchAll(GROUP)].map((m) => m[1].split('|').map((s) => s.trim()));
export function choices(secret, gateId, userId, text) {
  const h = mac(secret, `word ${gateId} ${userId}`);
  return groups(text).map((g, i) => h[i % h.length] % g.length);
}
export function reword(text, picks) {
  let i = 0;
  return String(text).replace(GROUP, (m, body) => body.split('|')[picks[i++]].trim());
}

// One reader's copy: their wording, then their spacing.
export const personal = (secret, gateId, userId, text) => watermark(reword(text, choices(secret, gateId, userId, text)), markBits(secret, gateId, userId));

// Text as a relay may have cleaned it: case, spacing, invisible characters and typographic punctuation do not count.
const norm = (s) => String(s).toLowerCase()
  .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, '')
  .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015]/g, '-').replace(/\u2026/g, '...')
  .replace(/\s+/g, ' ').trim();

// Which choice of each group a found text shows (-1: cannot tell). null when none can be told. A choice counts
// only where it stands in the message, between the words around it, so the same word elsewhere says nothing.
export function readWording(text, found) {
  const f = norm(found);
  const all = groups(text);
  let k = 0;
  const pieces = norm(String(text).replace(GROUP, () => `\u0001${k++}\u0001`)).split(/\u0001\d+\u0001/);
  const seen = all.map((g, i) => {
    const before = pieces[i].slice(-16);
    const after = pieces[i + 1].slice(0, 16);
    if (before.length + after.length < 6) return -1;
    const hits = g.map((o, n) => [norm(o), n]).filter(([o]) => o && f.includes(before + o + after)).sort((x, y) => y[0].length - x[0].length);
    return hits.length ? hits[0][1] : -1;
  });
  return seen.some((x) => x >= 0) ? seen : null;
}

// Whose copy is this? `found` is a reference code or the leaked text itself; gates: { id: { presses: { userId: [ms] } } }.
// Returns [{ gate, user, by }], most certain first. Gates carry their text for the wording check.
export function trace(secret, gates, found) {
  const out = [];
  const code = String(found).trim().toUpperCase().replace(/^REF[:\s]*/, '');
  const isCode = /^[A-Z2-9]{6}$/.test(code);
  const marks = isCode ? null : readMarks(found);
  for (const [gateId, gate] of Object.entries(gates)) {
    const seen = isCode || !gate.text ? null : readWording(gate.text, found);
    for (const userId of Object.keys(gate.presses || {})) {
      if (isCode) {
        if (refCode(secret, gateId, userId) === code) out.push({ gate: gateId, user: userId, by: 'code' });
      } else if (marks.count >= 8) {
        const mask = marks.count >= BITS ? 0xffff : (1 << marks.count) - 1;
        if ((markBits(secret, gateId, userId) & mask) === (marks.bits & mask)) out.push({ gate: gateId, user: userId, by: `spacing (${marks.count} marks)` });
      }
      if (seen) {
        const mine = choices(secret, gateId, userId, gate.text);
        const known = seen.filter((x) => x >= 0).length;
        if (seen.every((x, i) => x < 0 || x === mine[i]) && !out.some((x) => x.gate === gateId && x.user === userId)) out.push({ gate: gateId, user: userId, by: `wording (${known} of ${seen.length} choices)` });
      }
    }
  }
  return out;
}
