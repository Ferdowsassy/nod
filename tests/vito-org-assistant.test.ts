import assert from 'node:assert/strict';
import test from 'node:test';
import { systemPrompt, coreSkills, firstInstruction } from '../src/runtime/prompt.ts';
import { nodActions } from '../src/runtime/tools.ts';
import {
  loadKnowledgeDocs,
  readKnowledge,
  searchKnowledge,
  vitoOrgSystemContext,
} from '../src/shared/vito/knowledge/index.ts';
import {
  buildDeskPulseBrief,
  runVitoTool,
  vitoManageActions,
  vitoToolCatalogue,
  vitoToolRegistry,
} from '../src/server/vito/tool-registry.ts';

const fakeWorkspace = {
  instructions: 'Workspace instructions for tests.',
} as Parameters<typeof systemPrompt>[0];

test('org knowledge layer loads editable markdown docs', () => {
  const docs = loadKnowledgeDocs();
  const ids = docs.map((doc) => doc.id);
  for (const id of [
    'company',
    'fleet-and-destinations',
    'bookings-workflow',
    'roles-and-teams',
    'policies',
  ]) {
    assert.ok(ids.includes(id), `missing knowledge doc ${id}`);
  }
  const company = readKnowledge('company');
  assert.ok(company);
  assert.match(company!.body, /Vito Nautika/);
  assert.match(company!.body, /Approve\+Send/);
  const hits = searchKnowledge('NauSYS offer');
  assert.ok(hits.some((hit) => hit.id === 'bookings-workflow' || hit.id === 'policies'));
});

test('tool registry exposes whats_new and knowledge actions', () => {
  const actions = new Set(vitoManageActions);
  assert.ok(actions.has('vito_whats_new'));
  assert.ok(actions.has('vito_knowledge_search'));
  assert.ok(actions.has('vito_knowledge_read'));
  for (const action of vitoManageActions) {
    assert.ok(nodActions.includes(action as (typeof nodActions)[number]), action);
  }
  assert.match(vitoToolCatalogue(), /vito_whats_new/);
  assert.equal(vitoToolRegistry.length, new Set(vitoToolRegistry.map((tool) => tool.action)).size);
});

test('vito_whats_new returns a desk pulse shape without sending', async () => {
  const pulse = (await runVitoTool(
    'vito_whats_new',
    {},
    {
      sync: async () => {
        throw new Error('sync should not run for whats_new');
      },
      pollStatus: () => ({ ok: true }),
    },
  )) as {
    headline: string;
    counts: Record<string, number>;
    guidance: string[];
    stagedDrafts: unknown[];
  };
  assert.match(pulse.headline, /Vito Nautika/i);
  assert.ok(typeof pulse.counts.stagedDrafts === 'number');
  assert.ok(pulse.guidance.some((line) => /Approve\+Send/i.test(line)));
  assert.ok(Array.isArray(pulse.stagedDrafts));
});

test('vito_knowledge_read returns body and rejects unknown ids', async () => {
  const ok = (await runVitoTool(
    'vito_knowledge_read',
    { id: 'policies' },
    {
      sync: async () => {
        throw new Error('unused');
      },
      pollStatus: () => ({}),
    },
  )) as { id: string; body: string };
  assert.equal(ok.id, 'policies');
  assert.match(ok.body, /Never free-send|Never write to NauSYS/i);

  const missing = (await runVitoTool(
    'vito_knowledge_read',
    { id: 'not-a-real-doc' },
    {
      sync: async () => {
        throw new Error('unused');
      },
      pollStatus: () => ({}),
    },
  )) as { error: string; available: string[] };
  assert.match(missing.error, /Unknown knowledge id/);
  assert.ok(missing.available.includes('company'));
});

test('system prompt carries Vito org context and core skill', () => {
  assert.ok(coreSkills.includes('vito-charter'));
  const prompt = systemPrompt(fakeWorkspace);
  assert.match(prompt, /Vito Nautika organisation assistant/i);
  assert.match(prompt, /vito_whats_new/);
  assert.match(prompt, /never free-send/i);
  assert.match(prompt, /do not start a research task for internal desk pulse/i);
  assert.match(vitoOrgSystemContext(), /organisation assistant/);
});

test('chat request data includes injected vitoDeskPulse from orgBrief', () => {
  const pulse = buildDeskPulseBrief();
  const instruction = firstInstruction(
    {
      threadId: '00000000-0000-0000-0000-000000000001',
      turnId: '00000000-0000-0000-0000-000000000002',
      sessionId: '00000000-0000-0000-0000-000000000001',
      prompt: 'whats new with vitonautika?',
      history: [],
      attachments: [],
      workspacePath: '/tmp',
      signal: AbortSignal.abort(),
      orgBrief: pulse,
      emit() {},
      async reply() {},
      delta() {},
      async readAttachment() {
        return new Uint8Array();
      },
      async requestCredential() {
        throw new Error('unused');
      },
    } as unknown as Parameters<typeof firstInstruction>[0],
    false,
    new Set(),
  );
  assert.match(instruction, /vitoDeskPulse/);
  assert.match(instruction, /Vito Nautika desk pulse|stagedDrafts|newInbound/i);
});
