import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REPLY_EXAMPLES,
  buildDraftPrompt,
  fallbackCustomerReply,
  type DraftFacts,
} from '../src/server/vito/reply-guidance.ts';

const sampleFacts: DraftFacts = {
  customerName: 'Alex',
  subject: 'Re: Charter Offer: Helen Rose (March 6-13, 2027)',
  customerText: 'I would like this yacht with skipper',
  yacht: 'Helen Rose',
  start: '2027-03-06',
  end: '2027-03-13',
  guests: '',
  skipper: true,
  hostess: false,
  findings: [
    'For Helen Rose, 6 March 2027–13 March 2027: currently showing as available on Nausys live.',
    'Charter price for that entire period: €2,410.08 (list €3,012.60).',
  ],
  liveSource: 'Nausys live',
  live: true,
};

test('reply examples are anonymized orientation, not hard rules', () => {
  assert.match(REPLY_EXAMPLES, /orientation, not scripts/i);
  assert.doesNotMatch(REPLY_EXAMPLES, /always\s+must|never\s+say|MUST\s+/);
  assert.doesNotMatch(REPLY_EXAMPLES, /@gmx\.de|@yahoo\.com|@gmail\.com|@icloud\.com/i);
  assert.doesNotMatch(REPLY_EXAMPLES, /\+49\s*\d|Nordendstraße|Mottinger|Schmucki|Günther/i);
});

test('draft prompt feeds facts + examples and stays descriptive', () => {
  const prompt = buildDraftPrompt(sampleFacts);
  assert.match(prompt, /FACTS:/);
  assert.match(prompt, /Helen Rose/);
  assert.match(prompt, /skipperRequested": true/);
  assert.match(prompt, /Examples of how our team handles these/);
  assert.match(prompt, /adapt freely/i);
  assert.match(prompt, /not scripts|always\/never rules/i);
  assert.match(prompt, /Do not invent/);
});

test('fallback reply is factual and reflects skipper without rigid CTA branches', () => {
  const text = fallbackCustomerReply(sampleFacts);
  assert.match(text, /Dear Alex/);
  assert.match(text, /Helen Rose/);
  assert.match(text, /skipper/i);
  assert.match(text, /€2,410\.08/);
  assert.doesNotMatch(text, /Approve\+Send|Customer wrote:|Desk lookup/);
  assert.doesNotMatch(text, /reply with any changes \(crew\/skipper/);
});
