import { loadVitoEnv } from '../src/server/vito/env.ts';
import {
  OFFER_NUMBER_PLACEHOLDER,
  buildCrmOffer,
  crmStatus,
  listCrmBoats,
} from '../src/server/vito/crm.ts';
import { stageDraft } from '../src/server/vito/drafts.ts';
import { sendApproved } from '../src/server/vito/mail.ts';

loadVitoEnv();

const boats = listCrmBoats();
console.log('status', crmStatus());
console.log(
  'boats',
  boats.map((b) => b.name),
);
const boat = boats[0];
if (!boat) throw new Error('no boats');

const nausysNumber = 'OPT-SMOKE-1001';
const offerText =
  'Charter week 12–19 Jul 2027 · Contessa base price on request · Skipper optional · TransitLog Exclusive.';

const pending = await buildCrmOffer({
  customerId: 1,
  customerEmail: 'alex.rivera@example.test',
  customerName: 'Alex Rivera',
  boatId: boat.id,
  lang: 'de',
  offerNumber: OFFER_NUMBER_PLACEHOLDER,
});
console.log('pending', pending.subject, 'htmlBytes', pending.html.length);
if (!pending.html.includes('PENDING-NAUSYS')) {
  throw new Error('pending build missing PENDING-NAUSYS in HTML');
}
if (!pending.html.includes('Additional Costs') && !pending.html.includes('Nebenkosten')) {
  // EN extras heading or DE equivalent — wrappers embed extras tables.
  console.warn('warn: extras section heading not found (check wrapper language)');
}

const built = await buildCrmOffer({
  customerId: 1,
  customerEmail: 'alex.rivera@example.test',
  customerName: 'Alex Rivera',
  boatId: boat.id,
  lang: 'en',
  offerNumber: nausysNumber,
  text: offerText,
});
console.log('built', built.subject, 'htmlBytes', built.html.length);
if (!built.subject.includes(nausysNumber)) {
  throw new Error(`subject missing NauSYS number: ${built.subject}`);
}
if (!built.html.includes(nausysNumber)) {
  throw new Error('HTML missing NauSYS Suggestion ID');
}
if (!built.html.includes(offerText.slice(0, 24))) {
  throw new Error('HTML missing offer text / extras notes');
}
if (!built.html.includes('Extra Services') && !built.html.includes('Additional Costs')) {
  throw new Error('HTML missing CRM extras tables from Offer-tab wrapper');
}

const draft = stageDraft({
  to: 'alex.rivera@example.test',
  subject: built.subject,
  body: 'CRM offer smoke with NauSYS number',
  source: 'crm-offer-test',
  kind: 'crm-offer',
  crmOffer: {
    folder: 'boats',
    customerId: 1,
    boatId: boat.id,
    boatName: boat.name,
    lang: 'en',
    offerNumber: nausysNumber,
    html: built.html,
  },
});
console.log('staged', draft.id, draft.kind, draft.crmOffer?.offerNumber);

const send = await sendApproved(draft, 'Approve+Send');
console.log('send', send);
if (!('simulated' in send) || !send.simulated) {
  throw new Error('expected VITO_CRM_SEND=simulate for smoke');
}
