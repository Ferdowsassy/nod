import { loadVitoEnv } from './env.mjs';
import { listDrafts, stageDraft, upsertInbound } from './drafts.mjs';
import { mailStatus, maybeAutoDraft, syncInbound } from './mail.mjs';
import { freeYachtsSearch, nausysStatus } from './nausys.mjs';

loadVitoEnv();

const [cmd, ...args] = process.argv.slice(2);

async function main() {
  if (cmd === 'status') {
    console.log(
      JSON.stringify(
        { mail: mailStatus(), nausys: nausysStatus(), staged: listDrafts('staged').length },
        null,
        2,
      ),
    );
    return;
  }
  if (cmd === 'sync') {
    const messages = await syncInbound(40);
    const { added } = upsertInbound(messages);
    const already = new Set(
      listDrafts()
        .filter((d) => d.source === 'auto-draft' && d.threadId)
        .map((d) => d.threadId),
    );
    const drafts = maybeAutoDraft(
      messages.filter((m) => !already.has(m.id)),
      stageDraft,
    );
    console.log(JSON.stringify({ imported: added, autoDrafts: drafts.length }, null, 2));
    return;
  }
  if (cmd === 'nausys') {
    const [start, end] = args;
    console.log(JSON.stringify(await freeYachtsSearch({ start, end }), null, 2));
    return;
  }
  console.log(`Usage:
  node src/cli.mjs status
  node src/cli.mjs sync
  node src/cli.mjs nausys <start> <end>`);
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
