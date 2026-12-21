// Read receipts.
//
// Measured December 2026: Discord fetches an embed's image and thumbnail when the message is posted, but the
// small pictures beside the author and the footer only when an app draws the message for somebody, and then
// once (the image proxy keeps it). So a footer picture with an address used in one message only is a read
// receipt: one fetch, the first time a real Discord app showed that message on a screen.
//
// A program that holds an account (a relay) gets the same message over the gateway and never draws anything.
// It does not matter what status the account shows: invisible accounts draw messages like everyone else.
//
// The answer to a click-to-view press carries a receipt. Pressed and never shown = a program pressed.
//
// Not in direct messages: there Discord itself fetches every picture within a second of the post (measured:
// all four embed pictures, for an account with no app open), so a receipt in a direct message means nothing.

// The first time an app drew the message a receipt belongs to. Later fetches (another size, a second device)
// change nothing. Returns true when this fetch is that first time.
export function firstView(canary, rec) {
  if (rec.c !== 'view') return false;
  return canary.hits.filter((h) => h.c === 'view').length === 1;
}
