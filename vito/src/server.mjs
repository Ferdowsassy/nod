import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deskListen, loadVitoEnv } from './env.mjs';
import {
  getDraft,
  listDrafts,
  listInbound,
  markSent,
  rejectDraft,
  stageDraft,
  upsertInbound,
} from './drafts.mjs';
import { mailStatus, maybeAutoDraft, sendApproved, syncInbound } from './mail.mjs';
import { freeYachtsSearch, nausysStatus } from './nausys.mjs';
import { browserStatus, openUrl } from './browser.mjs';

loadVitoEnv();

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '../public');

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/status') {
    return json(res, 200, {
      mail: mailStatus(),
      nausys: nausysStatus(),
      browser: browserStatus(),
      drafts: {
        staged: listDrafts('staged').length,
        sent: listDrafts('sent').length,
        rejected: listDrafts('rejected').length,
      },
      hardRules: [
        'Never send email without human Approve+Send',
        'Never write to NauSYS',
        'No WordPress/Hostinger mutations',
      ],
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/inbound') {
    return json(res, 200, { messages: listInbound(80) });
  }

  if (req.method === 'POST' && url.pathname === '/api/sync') {
    const messages = await syncInbound(40);
    const { added } = upsertInbound(messages);
    const already = new Set(
      listDrafts()
        .filter((d) => d.source === 'auto-draft' && d.threadId)
        .map((d) => d.threadId),
    );
    const fresh = messages.filter((m) => !already.has(m.id));
    const drafts = maybeAutoDraft(fresh, stageDraft);
    return json(res, 200, { ok: true, imported: added, autoDrafts: drafts.length, messages });
  }

  if (req.method === 'GET' && url.pathname === '/api/drafts') {
    const status = url.searchParams.get('status') || undefined;
    return json(res, 200, { drafts: listDrafts(status) });
  }

  if (req.method === 'POST' && url.pathname === '/api/drafts') {
    const body = await readBody(req);
    const draft = stageDraft(body);
    return json(res, 201, { draft });
  }

  if (
    req.method === 'POST' &&
    url.pathname.startsWith('/api/drafts/') &&
    url.pathname.endsWith('/reject')
  ) {
    const id = url.pathname.split('/')[3];
    return json(res, 200, { draft: rejectDraft(id) });
  }

  if (
    req.method === 'POST' &&
    url.pathname.startsWith('/api/drafts/') &&
    url.pathname.endsWith('/approve-send')
  ) {
    const id = url.pathname.split('/')[3];
    const body = await readBody(req);
    const draft = getDraft(id);
    if (!draft) return json(res, 404, { error: 'Draft not found' });
    // Human confirmation gate — chat/tools cannot bypass this endpoint contract.
    const result = await sendApproved(draft, { confirm: body.confirm });
    const saved = markSent(id, result.messageId);
    return json(res, 200, { draft: saved, send: result });
  }

  if (req.method === 'GET' && url.pathname === '/api/nausys/free-yachts') {
    const start = url.searchParams.get('start');
    const end = url.searchParams.get('end');
    if (!start || !end) return json(res, 400, { error: 'start and end required (YYYY-MM-DD)' });
    return json(res, 200, await freeYachtsSearch({ start, end }));
  }

  if (req.method === 'POST' && url.pathname === '/api/browser/open') {
    const body = await readBody(req);
    return json(res, 200, await openUrl(body.url));
  }

  return json(res, 404, { error: 'Not found' });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    const file = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
    if (file.includes('..')) return json(res, 400, { error: 'Bad path' });
    const html = readFileSync(join(publicDir, file));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  } catch (error) {
    json(res, 500, { error: error.message || String(error) });
  }
});

const { host, port } = deskListen();
server.listen(port, host, () => {
  console.log(`Vito review desk on http://${host}:${port}`);
  console.log('Approve+Send is the only send path. NauSYS is read-only.');
});
