// Click-to-view messages: the text is only shown to whoever presses the button, so the bot knows who read it,
// and every reader gets a copy that is marked as theirs.
//
// Two things come out of that:
//   - A person presses once. A relay that mirrors buttons presses again for every reader on its side, with the
//     same account each time: repeated presses from one account are a relay.
//   - If the text turns up somewhere else, its marks say whose copy it was: a short reference code under the
//     text, and a pattern of single and double spaces between the first words (hard to notice on screen,
//     a copy keeps them).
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

// Whose copy is this? `found` is a reference code or the leaked text itself; gates: { id: { presses: { userId: [ms] } } }.
// Returns [{ gate, user, by }], most certain first.
export function trace(secret, gates, found) {
  const out = [];
  const code = String(found).trim().toUpperCase().replace(/^REF[:\s]*/, '');
  const isCode = /^[A-Z2-9]{6}$/.test(code);
  const marks = isCode ? null : readMarks(found);
  for (const [gateId, gate] of Object.entries(gates)) {
    for (const userId of Object.keys(gate.presses || {})) {
      if (isCode) {
        if (refCode(secret, gateId, userId) === code) out.push({ gate: gateId, user: userId, by: 'code' });
      } else if (marks.count >= 8) {
        const mask = marks.count >= BITS ? 0xffff : (1 << marks.count) - 1;
        if ((markBits(secret, gateId, userId) & mask) === (marks.bits & mask)) out.push({ gate: gateId, user: userId, by: `spacing (${marks.count} marks)` });
      }
    }
  }
  return out;
}
