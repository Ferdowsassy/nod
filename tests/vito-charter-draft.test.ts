import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { customerReplyPortion, extractCharterHints } from '../src/server/vito/mail.ts';
import { formatCustomerWroteText } from '../src/server/vito/mime-text.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/vito');

function load(name: string) {
  return readFileSync(join(fixtures, name), 'utf8');
}

test('inherits yacht and EU dotted dates from short inquiry / subject style text', () => {
  const text = load('inquiry-eu-dates.txt');
  const hints = extractCharterHints(`Booking Request 11.-18.09.27\n${text}`);
  assert.equal(hints.yacht, 'Contessa di Mare');
  assert.equal(hints.start, '2027-09-11');
  assert.equal(hints.end, '2027-09-18');
  assert.equal(hints.guests, '7');
  assert.equal(hints.skipper, false);
});

test('short skipper reply inherits Helen Rose dates from subject/quote and notes skipper', () => {
  const body = load('short-skipper-reply.txt');
  const hints = extractCharterHints(`Re: Charter Offer: Helen Rose (March 6-13, 2027)\n${body}`);
  assert.equal(hints.yacht, 'Helen Rose');
  assert.equal(hints.start, '2027-03-06');
  assert.equal(hints.end, '2027-03-13');
  assert.equal(hints.skipper, true);
  assert.match(customerReplyPortion(body), /with skipper/i);
  assert.doesNotMatch(customerReplyPortion(body), /PENDING-NAUSYS/);
});

test('web booking request parses yacht, EU range, and skipper=no', () => {
  const text = load('web-booking-request.txt');
  const hints = extractCharterHints(
    `Vito Nautika - New Bookings Request - Atlantic – Lagoon 400 - 11.09.2027 - 18.09.2027\n${text}`,
  );
  assert.match(hints.yacht, /Atlantic|Lagoon 400/i);
  assert.equal(hints.start, '2027-09-11');
  assert.equal(hints.end, '2027-09-18');
  assert.equal(hints.skipper, false);
});

test('Yolo from/to June enquiry parses week', () => {
  const text = load('yolo-week-enquiry.txt');
  const hints = extractCharterHints(`Re: Follow the Sun 2027\n${text}`);
  assert.equal(hints.yacht, 'Yolo');
  assert.equal(hints.start, '2027-06-05');
  assert.equal(hints.end, '2027-06-12');
});

test('formatCustomerWroteText strips QP = crumbs and keeps newlines', () => {
  const mangled = load('qp-softbreak-collapsed.txt');
  const formatted = formatCustomerWroteText(mangled, 2000);
  assert.match(formatted, /I would like this yacht with skipper/);
  assert.doesNotMatch(formatted, /=\s*</);
  assert.doesNotMatch(formatted, /Offer:\s*=\s*Helen/);
  assert.doesNotMatch(formatted, /28\.=/);
  // Newline-preserving path: either real newlines or at least no "= " crumbs.
  const withBreaks = formatCustomerWroteText(load('short-skipper-reply.txt'), 2000);
  assert.match(withBreaks, /I would like this yacht with skipper/);
  assert.match(withBreaks, /\n/);
  assert.doesNotMatch(withBreaks, /Approve\+Send/);
});
