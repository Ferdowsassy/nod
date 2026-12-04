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

const built = await buildCrmOffer({
  customerId: 1,
  customerEmail: 'alex.rivera@example.test',
  customerName: 'Alex Rivera',
  boatId: boat.id,
  lang: 'de',
  offerNumber: OFFER_NUMBER_PLACEHOLDER,
});
console.log('built', built.subject, 'htmlBytes', built.html.length);

const draft = stageDraft({
  to: 'alex.rivera@example.test',
  subject: built.subject,
  body: 'CRM offer smoke',
  source: 'crm-offer-test',
  kind: 'crm-offer',
  crmOffer: {
    folder: 'boats',
    customerId: 1,
    boatId: boat.id,
    boatName: boat.name,
    lang: 'de',
    offerNumber: OFFER_NUMBER_PLACEHOLDER,
    html: built.html,
  },
});
console.log('staged', draft.id, draft.kind, draft.crmOffer?.offerNumber);

const send = await sendApproved(draft, 'Approve+Send');
console.log('send', send);
