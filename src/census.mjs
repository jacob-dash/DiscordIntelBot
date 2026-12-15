// Read receipts, and the census built on them.
//
// Measured December 2026: Discord fetches an embed's image and thumbnail when the message is posted, but the
// small pictures beside the author and the footer only when an app draws the message for somebody, and then
// once (the image proxy keeps it). So a footer picture with an address used in one message only is a read
// receipt: one fetch, the first time a real Discord app showed that message on a screen.
//
// A program that holds an account (a relay) gets the same message over the gateway and never draws anything.
// It does not matter what status the account shows: invisible accounts draw messages like everyone else.
//
// Two uses:
//   - The answer to a click-to-view press carries a receipt. Pressed and never shown = a program pressed.
//   - The census: a private thread with a ping and a receipt for every account that never shows a sign of life.
//     Whoever opens it has a person behind it. Whoever never does is an account nobody looks through.
//
// Not in direct messages: there Discord itself fetches every picture within a second of the post (measured:
// all four embed pictures, for an account with no app open), so a receipt in a direct message means nothing.

// census: { at, by, why, t: { userId: { sent: ms | null, err: text | null, r: canary id, seen: ms | null } } }
export function summary(census, now = Date.now()) {
  const out = { opened: [], unopened: [], unreachable: [], waiting: [] };
  for (const [uid, t] of Object.entries((census && census.t) || {})) {
    if (t.seen) out.opened.push(uid);
    else if (t.err) out.unreachable.push(uid);
    else if (!t.sent) out.waiting.push(uid);
    else out.unopened.push(uid);
  }
  out.age = census ? now - census.at : 0;
  return out;
}

// The first time an app drew the message a receipt belongs to. Later fetches (another size, a second device)
// change nothing. Returns true when this fetch is that first time.
export function firstView(canary, rec) {
  if (rec.c !== 'view') return false;
  return canary.hits.filter((h) => h.c === 'view').length === 1;
}
