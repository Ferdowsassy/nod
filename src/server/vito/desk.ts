import type { FastifyInstance } from 'fastify';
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
import { loadVitoEnv } from './env.ts';
import { mailStatus, maybeAutoDraft, sendApproved, syncInbound } from './mail.ts';
import { freeYachtsSearch, nausysStatus, searchFleet } from './nausys.ts';
import { createMailPoller } from './poll.ts';
import { listThreads } from './threads.ts';

export const vitoManageActions = [
  'vito_status',
  'vito_sync_inbound',
  'vito_list_inbound',
  'vito_list_drafts',
  'vito_list_threads',
  'vito_stage_draft',
  'vito_nausys_free_yachts',
] as const;

export type VitoManageAction = (typeof vitoManageActions)[number];

export function createVitoDesk() {
  loadVitoEnv();

  async function sync(options?: { refreshDrafts?: boolean }) {
    const messages = await syncInbound(40);
    const { added } = upsertInbound(messages);
    const stagedByThread = new Set(
      listDrafts('staged')
        .filter((d) => d.source === 'auto-draft' && d.threadId)
        .map((d) => d.threadId as string),
    );
    const sentOrRejected = new Set(
      listDrafts()
        .filter((d) => d.source === 'auto-draft' && d.threadId && d.status !== 'staged')
        .map((d) => d.threadId as string),
    );
    // New inbound → stage; existing staged auto-drafts → refresh with fleet lookup on sync.
    const targets = messages.filter((m) => {
      if (sentOrRejected.has(m.id) && !stagedByThread.has(m.id)) return false;
      if (!stagedByThread.has(m.id)) return true;
      return options?.refreshDrafts !== false;
    });
    const drafts = await maybeAutoDraft(targets, { replaceStaged: true });
    return {
      ok: true,
      imported: added,
      autoDrafts: drafts.length,
      refreshed: drafts.filter((d) => stagedByThread.has(d.threadId || '')).length,
      messages,
    };
  }

  const poller = createMailPoller(async () => {
    const result = await sync();
    return { imported: result.imported };
  });

  async function manage(action: string, args: Record<string, unknown>) {
    if (action === 'vito_status') {
      const mail = mailStatus();
      return {
        product: vitoProduct,
        mail: {
          ...mail,
          on: mail.live,
          label: mail.live ? 'on' : 'off',
        },
        poll: poller.status(),
        nausys: nausysStatus(),
        drafts: {
          staged: listDrafts('staged').length,
          sent: listDrafts('sent').length,
          rejected: listDrafts('rejected').length,
        },
        inbound: { count: listInbound(200).length },
        threads: { count: listThreads().length },
        model: {
          default: process.env.LLM_MODEL || process.env.OLLAMA_MODEL || 'gemma4:latest',
          provider: process.env.LLM_PROVIDER || 'compatible',
          note: 'gemma4:latest reports Ollama tools+vision; keep context ≥65536 for Nod.',
        },
        hardRules: [
          'Never send email without human Approve+Send on Booking',
          'Never write to NauSYS',
          'No WordPress or Hostinger mutations',
        ],
      };
    }
    if (action === 'vito_sync_inbound') return sync();
    if (action === 'vito_list_inbound') {
      const limit = z.number().int().min(1).max(100).optional().parse(args.limit) ?? 40;
      return { messages: listInbound(limit) };
    }
    if (action === 'vito_list_drafts') {
      const status = z.string().optional().parse(args.status);
      return { drafts: listDrafts(status) };
    }
    if (action === 'vito_list_threads') {
      return { threads: listThreads() };
    }
    if (action === 'vito_stage_draft') {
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
    }
    if (action === 'vito_nausys_free_yachts') {
      const input = z
        .object({
          start: z.string().min(1),
          end: z.string().min(1),
          query: z.string().optional(),
        })
        .parse(args);
      if (input.query) return searchFleet(input.query, input.start, input.end);
      return freeYachtsSearch(input.start, input.end);
    }
    throw new Error(`Unknown Vito action: ${action}`);
  }

  function registerRoutes(app: FastifyInstance) {
    app.get('/api/vito/status', async () => manage('vito_status', {}));
    app.get('/api/vito/inbound', async () => ({ messages: listInbound(80) }));
    app.get('/api/vito/threads', async () => ({ threads: listThreads() }));
    app.post('/api/vito/sync', async () => sync());
    app.get<{ Querystring: { status?: string } }>('/api/vito/drafts', async (request) => ({
      drafts: listDrafts(request.query.status),
    }));
    app.post('/api/vito/drafts', async (request) => {
      const body = z
        .object({
          to: z.string().min(1),
          subject: z.string().min(1),
          body: z.string(),
          threadId: z.string().optional(),
          inReplyTo: z.string().optional(),
          source: z.string().optional(),
        })
        .parse(request.body);
      return { draft: stageDraft(body) };
    });
    app.post<{ Params: { id: string } }>('/api/vito/drafts/:id/reject', async (request) => ({
      draft: rejectDraft(request.params.id),
    }));
    app.post<{ Params: { id: string } }>('/api/vito/drafts/:id/approve-send', async (request) => {
      const body = z.object({ confirm: z.string() }).parse(request.body);
      const draft = getDraft(request.params.id);
      if (!draft) {
        const error = new Error('Draft not found');
        (error as Error & { statusCode?: number }).statusCode = 404;
        throw error;
      }
      const result = await sendApproved(draft, body.confirm);
      return { draft: markSent(draft.id, result.messageId), send: result };
    });
    app.get<{ Querystring: { start?: string; end?: string; query?: string } }>(
      '/api/vito/nausys/free-yachts',
      async (request) => {
        const start = request.query.start;
        const end = request.query.end;
        if (!start || !end) {
          const error = new Error('start and end required (YYYY-MM-DD)');
          (error as Error & { statusCode?: number }).statusCode = 400;
          throw error;
        }
        if (request.query.query) return searchFleet(request.query.query, start, end);
        return freeYachtsSearch(start, end);
      },
    );
  }

  return {
    registerRoutes,
    manage,
    actions: vitoManageActions,
    start() {
      poller.start();
    },
    stop() {
      return poller.stop();
    },
  };
}

export type VitoDesk = ReturnType<typeof createVitoDesk>;
