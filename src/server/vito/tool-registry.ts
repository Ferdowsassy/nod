import { z } from 'zod';
import { vitoProduct } from '../../shared/vito-product.ts';
import {
  getDraft,
  listDrafts,
  listInbound,
  markSent,
  rejectDraft,
  stageDraft,
  upsertInbound,
} from './drafts.ts';
import {
  OFFER_NUMBER_PLACEHOLDER,
  buildCrmOffer,
  crmOfferRecipient,
  crmStatus,
  listCrmBoats,
} from './crm.ts';

export { OFFER_NUMBER_PLACEHOLDER };
import {
  loadKnowledgeDocs,
  readKnowledge,
  searchKnowledge,
} from '../../shared/vito/knowledge/index.ts';
import { mailStatus, maybeAutoDraft, sendApproved, syncInbound } from './mail.ts';
import { freeYachtsSearch, nausysStatus, searchFleet } from './nausys.ts';
import { listThreads } from './threads.ts';

export type VitoToolContext = {
  sync: (options?: { refreshDrafts?: boolean }) => Promise<{
    ok: true;
    imported: number;
    autoDrafts: number;
    refreshed: number;
    messages: Awaited<ReturnType<typeof syncInbound>>;
  }>;
  pollStatus: () => Record<string, unknown>;
};

export type VitoToolDefinition = {
  /** Stable action name exposed through the `nod` tool. */
  action: string;
  /** One-line description for the nod tool catalogue. */
  summary: string;
  /** Whether the action may mutate staged drafts / sync mail (still never free-sends). */
  mutates?: boolean;
  handle: (args: Record<string, unknown>, context: VitoToolContext) => Promise<unknown> | unknown;
};

export function buildDeskPulseBrief() {
  return whatsNewSummary();
}

function whatsNewSummary() {
  const inbound = listInbound(40);
  const staged = listDrafts('staged');
  const threads = listThreads().slice(0, 20);
  const mail = mailStatus();
  const nausys = nausysStatus();
  const crm = crmStatus();
  const recentInbound = inbound.slice(0, 8).map((message) => ({
    id: message.id,
    from: message.from,
    subject: message.subject,
    at: message.date,
    preview: (message.body || '').replace(/\s+/g, ' ').trim().slice(0, 160),
  }));
  const waiting = staged.slice(0, 12).map((draft) => ({
    id: draft.id,
    to: draft.to,
    subject: draft.subject,
    kind: draft.kind || draft.source,
    threadId: draft.threadId,
    status: draft.status,
  }));
  return {
    product: vitoProduct,
    headline: `${vitoProduct.fullName} desk pulse`,
    mail: {
      live: mail.live,
      address: mail.address,
      label: mail.live ? 'on' : 'off',
    },
    nausys: {
      live: nausys.live,
      configured: nausys.configured,
      mode: nausys.mode,
    },
    crm: {
      configured: crm.configured,
      sendMode: crm.sendMode,
      baseUrl: crm.baseUrl,
    },
    counts: {
      inboundListed: inbound.length,
      stagedDrafts: staged.length,
      threadsListed: threads.length,
      sentDrafts: listDrafts('sent').length,
      rejectedDrafts: listDrafts('rejected').length,
    },
    newInbound: recentInbound,
    stagedDrafts: waiting,
    activeThreads: threads.slice(0, 10).map((thread) => ({
      id: thread.id,
      contact: thread.contact,
      subject: thread.subject,
      lastInboundAt: thread.lastInboundAt,
      preview: thread.lastInboundPreview,
      draftStatuses: thread.drafts?.map((draft) => draft.status),
    })),
    guidance: [
      'Summarise what changed for the employee in plain language (EN/DE as they wrote).',
      'Staged drafts still need Booking → Approve+Send; chat did not send them.',
      'Use vito_list_threads / vito_list_drafts / vito_knowledge_read for deeper detail.',
    ],
  };
}

/**
 * Extensible Vito tool registry. Add a definition here and include its `action`
 * in `nodActions` (src/runtime/tools.ts) so the model can call it.
 */
export const vitoToolRegistry: VitoToolDefinition[] = [
  {
    action: 'vito_status',
    summary: 'Desk status: mail, NauSYS, CRM, draft counts, hard rules',
    handle(_args, context) {
      const mail = mailStatus();
      return {
        product: vitoProduct,
        mail: { ...mail, on: mail.live, label: mail.live ? 'on' : 'off' },
        poll: context.pollStatus(),
        nausys: nausysStatus(),
        crm: crmStatus(),
        drafts: {
          staged: listDrafts('staged').length,
          sent: listDrafts('sent').length,
          rejected: listDrafts('rejected').length,
        },
        inbound: { count: listInbound(200).length },
        threads: { count: listThreads().length },
        knowledge: { docs: loadKnowledgeDocs().map((doc) => ({ id: doc.id, title: doc.title })) },
        model: {
          default: process.env.LLM_MODEL || process.env.OLLAMA_MODEL || 'gemma4:latest',
          provider: process.env.LLM_PROVIDER || 'compatible',
          note: 'Prefer qwen2.5-coder-32k via OPENAI_COMPATIBLE tunnel when configured.',
        },
        hardRules: [
          'Never send email without human Approve+Send on Booking',
          'Never write to NauSYS (paste option/booking # into CRM Offer form)',
          'No WordPress or Hostinger mutations',
          'CRM offers: Offer-tab HTML via build-offer; Approve+Send → send-offer only',
        ],
      };
    },
  },
  {
    action: 'vito_whats_new',
    summary: 'Desk pulse: new inbound, staged drafts, threads, CRM/NauSYS notes',
    handle() {
      return whatsNewSummary();
    },
  },
  {
    action: 'vito_knowledge_search',
    summary: 'Search org knowledge markdown (company, fleet, workflow, roles, policies)',
    handle(args) {
      const input = z
        .object({
          query: z.string().min(1),
          limit: z.number().int().min(1).max(20).optional(),
        })
        .parse(args);
      return { results: searchKnowledge(input.query, input.limit ?? 6) };
    },
  },
  {
    action: 'vito_knowledge_read',
    summary: 'Read one org knowledge doc by id (e.g. company, policies)',
    handle(args) {
      const input = z.object({ id: z.string().min(1) }).parse(args);
      const doc = readKnowledge(input.id);
      if (!doc) {
        return {
          error: `Unknown knowledge id: ${input.id}`,
          available: loadKnowledgeDocs().map((item) => item.id),
        };
      }
      return { id: doc.id, title: doc.title, body: doc.body };
    },
  },
  {
    action: 'vito_sync_inbound',
    summary: 'IMAP sync + auto-draft refresh',
    mutates: true,
    handle(_args, context) {
      return context.sync();
    },
  },
  {
    action: 'vito_list_inbound',
    summary: 'List recent inbound customer messages',
    handle(args) {
      const limit = z.number().int().min(1).max(100).optional().parse(args.limit) ?? 40;
      return { messages: listInbound(limit) };
    },
  },
  {
    action: 'vito_list_drafts',
    summary: 'List staged/sent/rejected drafts',
    handle(args) {
      const status = z.string().optional().parse(args.status);
      return { drafts: listDrafts(status) };
    },
  },
  {
    action: 'vito_list_threads',
    summary: 'List contact threads with last inbound + draft links',
    handle() {
      return { threads: listThreads() };
    },
  },
  {
    action: 'vito_stage_draft',
    summary: 'Stage a customer reply for Booking Approve+Send (does not send)',
    mutates: true,
    handle(args) {
      const input = z
        .object({
          to: z.string().min(1),
          subject: z.string().min(1),
          body: z.string(),
          threadId: z.string().optional(),
          inReplyTo: z.string().optional(),
        })
        .parse(args);
      return {
        draft: stageDraft({ ...input, source: 'agent' }),
        note: 'Draft staged for Booking → Approve+Send. Chat cannot send.',
      };
    },
  },
  {
    action: 'vito_list_crm_boats',
    summary: 'List CRM boat products for formal offers',
    handle() {
      return { boats: listCrmBoats(), offerNumberPlaceholder: OFFER_NUMBER_PLACEHOLDER };
    },
  },
  {
    action: 'vito_stage_crm_offer',
    summary: 'Build CRM Offer-tab HTML and stage it (does not send; NauSYS number is manual)',
    mutates: true,
    async handle(args) {
      const input = z
        .object({
          customerId: z.number().int().positive(),
          customerEmail: z.string().email(),
          customerName: z.string().min(1),
          boatId: z.string().min(1),
          lang: z.enum(['de', 'en']),
          text: z.string().optional(),
          threadId: z.string().optional(),
          offerNumber: z.string().optional(),
        })
        .parse(args);
      const boats = listCrmBoats();
      const boat = boats.find((item) => item.id === input.boatId);
      if (!boat) throw new Error(`Unknown CRM boat id: ${input.boatId}. Use vito_list_crm_boats.`);
      const offerNumber =
        (input.offerNumber || OFFER_NUMBER_PLACEHOLDER).trim() || OFFER_NUMBER_PLACEHOLDER;
      const pendingNumber = offerNumber === OFFER_NUMBER_PLACEHOLDER;
      const built = await buildCrmOffer({
        customerId: input.customerId,
        customerEmail: input.customerEmail,
        customerName: input.customerName,
        boatId: input.boatId,
        lang: input.lang,
        text: input.text,
        offerNumber,
      });
      const draft = stageDraft({
        to: crmOfferRecipient(input.customerEmail),
        subject: built.subject,
        body: [
          `CRM Offer (${input.lang.toUpperCase()}) · ${boat.name}`,
          pendingNumber
            ? `NauSYS number: ${offerNumber} (paste real option/booking # when ready — Nod never writes NauSYS)`
            : `NauSYS option/booking #: ${offerNumber}`,
          `Customer #${input.customerId}: ${input.customerName}`,
          '',
          'HTML = CRM Offer-tab wrapper (yacht snippet + extras) via /build-offer.php.',
          'Approve+Send calls CRM /send-offer.php (not a Nod-invented email).',
        ].join('\n'),
        threadId: input.threadId,
        source: 'crm-offer',
        kind: 'crm-offer',
        crmOffer: {
          folder: 'boats',
          customerId: input.customerId,
          boatId: input.boatId,
          boatName: boat.name,
          lang: input.lang,
          offerNumber,
          html: built.html,
        },
      });
      return {
        draft,
        built: { subject: built.subject, htmlBytes: built.html.length },
        note: pendingNumber
          ? 'CRM Offer-tab HTML staged. Paste NauSYS option/booking # before Approve+Send when ready. Chat cannot send.'
          : `CRM Offer-tab HTML staged with NauSYS #${offerNumber}. Booking → Approve+Send. Chat cannot send.`,
      };
    },
  },
  {
    action: 'vito_nausys_free_yachts',
    summary: 'Read-only NauSYS / fleet availability for dates (optional yacht query)',
    handle(args) {
      const input = z
        .object({
          start: z.string().min(1),
          end: z.string().min(1),
          query: z.string().optional(),
        })
        .parse(args);
      if (input.query) return searchFleet(input.query, input.start, input.end);
      return freeYachtsSearch(input.start, input.end);
    },
  },
];

export const vitoManageActions = vitoToolRegistry.map((tool) => tool.action);

export type VitoManageAction = (typeof vitoManageActions)[number];

export function vitoToolCatalogue() {
  return vitoToolRegistry
    .map((tool) => `${tool.action}${tool.mutates ? ' (stages/sync only)' : ''}: ${tool.summary}`)
    .join('; ');
}

export async function runVitoTool(
  action: string,
  args: Record<string, unknown>,
  context: VitoToolContext,
) {
  const tool = vitoToolRegistry.find((entry) => entry.action === action);
  if (!tool) throw new Error(`Unknown Vito action: ${action}`);
  return tool.handle(args, context);
}

/** Helpers kept for HTTP approve-send routes. */
export const vitoHttpHelpers = {
  getDraft,
  rejectDraft,
  markSent,
  sendApproved,
  listInbound,
  listDrafts,
  listThreads,
  stageDraft,
  upsertInbound,
  maybeAutoDraft,
  syncInbound,
  listCrmBoats,
  freeYachtsSearch,
  searchFleet,
  OFFER_NUMBER_PLACEHOLDER,
  crmStatus,
};
