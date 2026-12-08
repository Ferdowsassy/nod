import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loadVitoEnv } from './env.ts';
import { createMailPoller } from './poll.ts';
import {
  OFFER_NUMBER_PLACEHOLDER,
  runVitoTool,
  vitoHttpHelpers,
  vitoManageActions,
  type VitoManageAction,
} from './tool-registry.ts';

export { vitoManageActions, type VitoManageAction };

export function createVitoDesk() {
  loadVitoEnv();

  async function sync(options?: { refreshDrafts?: boolean }) {
    const messages = await vitoHttpHelpers.syncInbound(40);
    const { added } = vitoHttpHelpers.upsertInbound(messages);
    const stagedByThread = new Set(
      vitoHttpHelpers
        .listDrafts('staged')
        .filter((d) => d.source === 'auto-draft' && d.threadId)
        .map((d) => d.threadId as string),
    );
    const sentOrRejected = new Set(
      vitoHttpHelpers
        .listDrafts()
        .filter((d) => d.source === 'auto-draft' && d.threadId && d.status !== 'staged')
        .map((d) => d.threadId as string),
    );
    const targets = messages.filter((m) => {
      if (sentOrRejected.has(m.id) && !stagedByThread.has(m.id)) return false;
      if (!stagedByThread.has(m.id)) return true;
      return options?.refreshDrafts !== false;
    });
    const drafts = await vitoHttpHelpers.maybeAutoDraft(targets, { replaceStaged: true });
    return {
      ok: true as const,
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

  const context = {
    sync,
    pollStatus: () => poller.status(),
  };

  async function manage(action: string, args: Record<string, unknown>) {
    return runVitoTool(action, args, context);
  }

  function registerRoutes(app: FastifyInstance) {
    app.get('/api/vito/status', async () => manage('vito_status', {}));
    app.get('/api/vito/whats-new', async () => manage('vito_whats_new', {}));
    app.get<{ Querystring: { query?: string; limit?: string } }>(
      '/api/vito/knowledge/search',
      async (request) => {
        const query = request.query.query?.trim();
        if (!query) {
          const error = new Error('query required');
          (error as Error & { statusCode?: number }).statusCode = 400;
          throw error;
        }
        const limit = request.query.limit ? Number(request.query.limit) : undefined;
        return manage('vito_knowledge_search', { query, limit });
      },
    );
    app.get<{ Params: { id: string } }>('/api/vito/knowledge/:id', async (request) =>
      manage('vito_knowledge_read', { id: request.params.id }),
    );
    app.get('/api/vito/inbound', async () => ({ messages: vitoHttpHelpers.listInbound(80) }));
    app.get('/api/vito/threads', async () => ({ threads: vitoHttpHelpers.listThreads() }));
    app.post('/api/vito/sync', async () => sync());
    app.get<{ Querystring: { status?: string } }>('/api/vito/drafts', async (request) => ({
      drafts: vitoHttpHelpers.listDrafts(request.query.status),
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
      return { draft: vitoHttpHelpers.stageDraft(body) };
    });
    app.get('/api/vito/crm/boats', async () => ({
      boats: vitoHttpHelpers.listCrmBoats(),
      offerNumberPlaceholder: OFFER_NUMBER_PLACEHOLDER,
      crm: vitoHttpHelpers.crmStatus(),
    }));
    app.post('/api/vito/crm/offers', async (request) => {
      const body = z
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
        .parse(request.body);
      return manage('vito_stage_crm_offer', body);
    });
    app.post<{ Params: { id: string } }>('/api/vito/drafts/:id/reject', async (request) => ({
      draft: vitoHttpHelpers.rejectDraft(request.params.id),
    }));
    app.post<{ Params: { id: string } }>('/api/vito/drafts/:id/approve-send', async (request) => {
      const body = z.object({ confirm: z.string() }).parse(request.body);
      const draft = vitoHttpHelpers.getDraft(request.params.id);
      if (!draft) {
        const error = new Error('Draft not found');
        (error as Error & { statusCode?: number }).statusCode = 404;
        throw error;
      }
      const result = await vitoHttpHelpers.sendApproved(draft, body.confirm);
      return { draft: vitoHttpHelpers.markSent(draft.id, result.messageId), send: result };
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
        if (request.query.query)
          return vitoHttpHelpers.searchFleet(request.query.query, start, end);
        return vitoHttpHelpers.freeYachtsSearch(start, end);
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
