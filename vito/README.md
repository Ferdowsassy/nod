# Vito Nautika desk on Nod

Local charter-ops adapters for [Nod](https://github.com/n8n-io/nod): IMAP inbound, staged outbound drafts, human **Approve+Send**, optional NauSYS reads, optional browser open. Nod’s agent loop stays upstream; this folder adds thin adapters and a review UI.

Fork: [Ferdowsassy/nod](https://github.com/Ferdowsassy/nod) · branch `cursor/vito-nautika-desk-f6c4`

## Hard constraints

| Rule                      | Enforcement                                                                            |
| ------------------------- | -------------------------------------------------------------------------------------- |
| No silent email send      | SMTP only via `/api/drafts/:id/approve-send` with body `{ "confirm": "Approve+Send" }` |
| NauSYS read-only          | Allowlisted GET-style reads; writes blocked; mock by default                           |
| Secrets out of git        | Use `vito/.env.local` (gitignored via `.env.*`)                                        |
| No WP/Hostinger mutations | Out of scope; not implemented                                                          |

## Run Nod (Ollama)

From the Nod repo root (sibling of ALAI):

```bash
# 1) Ollama with gemma4 (vision). Prefer ≥32k context for Nod tools.
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
ollama pull gemma4:latest

# 2) Nod env (repo root .env — never commit secrets)
cp .env.example .env
# set:
#   LLM_PROVIDER=compatible
#   LLM_MODEL=gemma4:latest
#   OPENAI_COMPATIBLE_BASE_URL=http://127.0.0.1:11434/v1
#   OPENAI_COMPATIBLE_API_KEY=ollama

# 3) Install + start (needs Docker Desktop / Compose + pnpm)
pnpm install --frozen-lockfile
pnpm start
```

Open the URL Nod prints (default host `127.0.0.1`, port from `PORT`, often `4310`).

Nod already asks before outside actions ([Approvals](https://nod.n8n.io/docs/trust/approvals/)). Vito mail send is _additionally_ gated by the review desk below so chat cannot free-send over IMAP/SMTP.

## Run the Vito review desk

```bash
cd vito
cp .env.example .env.local   # fill Hetzner IMAP/SMTP + allowlist
pnpm install
pnpm test
pnpm start                   # http://127.0.0.1:8787
```

Env names match the ALAI FastAPI desk (`VITO_MAIL_*`, `NAUSYS_*`, `OLLAMA_*`). Set `VITO_LOAD_ALAI_ENV=1` to reuse `~/Documents/ALAI/.env.local` without copying secrets into Nod. **Do not print or commit secrets.**

### Test path: inbound → draft → approve

1. Set `VITO_MAIL=imap` and credentials; put your test inbox on `VITO_MAIL_ALLOWLIST`.
2. Open `http://127.0.0.1:8787` → **Sync inbound mail**.
3. Confirm a staged draft appears (auto-draft on customer mail when `VITO_AUTO_DRAFT=1`).
4. Click **Approve+Send** once (or **Reject**). Without that exact confirmation, send is refused.
5. With mail disabled, approve still “sends” as simulated for dry runs.

CLI:

```bash
pnpm status
pnpm sync
node src/cli.mjs nausys 2026-07-01 2026-07-08
```

## Upstream vs customized

| Area                         | Upstream Nod                    | Vito customization                        |
| ---------------------------- | ------------------------------- | ----------------------------------------- |
| Agent loop / trust / browser | Unchanged                       | Use as-is                                 |
| Models                       | OpenAI-compatible / Ollama docs | Default env: `gemma4:latest` @ `11434/v1` |
| Gmail via Composio           | Available                       | Optional; Vito uses Hetzner IMAP/SMTP     |
| IMAP/SMTP + draft queue      | Not built-in                    | `vito/` adapters + review UI              |
| NauSYS                       | None                            | Read-only adapter, mock default           |
| Operator skill               | Generic inbox skill             | `src/runtime/skills/vito-charter/`        |

## What’s next

- Connect Vito tools as a Nod owner MCP/CLI app once a publishable package URL exists (Nod pins npm/pypi sources; no stdio MCP in-app).
- Live NauSYS free-yacht parsing into a stable yacht list (reads only).
- Headed Playwright evidence pack when `VITO_BROWSER=1` beyond macOS `open`.
