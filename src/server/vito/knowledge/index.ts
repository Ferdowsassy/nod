import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vitoProduct } from '../../../shared/vito-product.ts';

const knowledgeDir = dirname(fileURLToPath(import.meta.url));

export type KnowledgeDoc = {
  id: string;
  title: string;
  path: string;
  body: string;
};

function titleFromMarkdown(body: string, fallback: string) {
  const heading = body.match(/^#\s+(.+)$/m);
  return (heading?.[1] || fallback).trim();
}

/** Load every `*.md` knowledge file (team-editable org layer). */
export function loadKnowledgeDocs(): KnowledgeDoc[] {
  const files = readdirSync(knowledgeDir)
    .filter((name) => name.endsWith('.md'))
    .sort();
  return files.map((name) => {
    const id = basename(name, '.md');
    const path = join(knowledgeDir, name);
    const body = readFileSync(path, 'utf8');
    return { id, title: titleFromMarkdown(body, id), path, body };
  });
}

export function readKnowledge(id: string): KnowledgeDoc | null {
  const normalized = id.trim().toLowerCase().replace(/\.md$/i, '');
  return loadKnowledgeDocs().find((doc) => doc.id === normalized) ?? null;
}

export function searchKnowledge(query: string, limit = 6) {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9äöüß]+/i)
    .map((term) => term.trim())
    .filter((term) => term.length > 1);
  const docs = loadKnowledgeDocs();
  if (!terms.length) {
    return docs.slice(0, limit).map((doc) => ({
      id: doc.id,
      title: doc.title,
      score: 0,
      excerpt: doc.body.slice(0, 280),
    }));
  }
  const scored = docs
    .map((doc) => {
      const hay = `${doc.id}\n${doc.title}\n${doc.body}`.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (hay.includes(term)) score += 1;
        if (doc.id.includes(term)) score += 2;
        if (doc.title.toLowerCase().includes(term)) score += 2;
      }
      if (!score) return null;
      const first = terms.map((term) => hay.indexOf(term)).filter((index) => index >= 0);
      const at = first.length ? Math.min(...first) : 0;
      const start = Math.max(0, at - 80);
      return {
        id: doc.id,
        title: doc.title,
        score,
        excerpt: doc.body.slice(start, start + 320).trim(),
      };
    })
    .filter(Boolean)
    .sort((a, b) => (b!.score !== a!.score ? b!.score - a!.score : a!.id.localeCompare(b!.id)));
  return scored.slice(0, limit) as {
    id: string;
    title: string;
    score: number;
    excerpt: string;
  }[];
}

/** Compact org identity injected into the main system prompt. */
export function vitoOrgSystemContext() {
  const docs = loadKnowledgeDocs();
  const catalogue = docs.map((doc) => `- ${doc.id}: ${doc.title}`).join('\n');
  return [
    `You are ${vitoProduct.name}, the organisation assistant for ${vitoProduct.fullName} (yacht charter). You help employees (bookings, sales, ops, finance, marketing, support) in English or German.`,
    'This Nod desktop build is the Vito desk: Booking UI + tools for mail threads/drafts, read-only NauSYS, and CRM offers.',
    'For company facts, procedures and “what’s new”, use Vito tools (`vito_whats_new`, `vito_knowledge_search` / `vito_knowledge_read`, threads, drafts, NauSYS, CRM) before guessing or web search. Keep desk status questions in chat — do not start a research task for internal desk pulse.',
    'Safety: stage customer email/CRM offers for Booking Approve+Send only; never free-send; never write NauSYS; never claim a message was sent from chat.',
    `Org knowledge files (skills-style markdown the team can edit under src/server/vito/knowledge/):\n${catalogue}`,
  ].join('\n');
}
