# Vito Nautika · ALAI on Nod

This fork is **one product**: open Nod and you get Vito’s charter-ops desk — chat, Booking review, Approve+Send, IMAP, and NauSYS reads. There is no separate sidecar UI.

## Run the single app

```bash
cd ~/Documents/nod

# Ollama (default model gemma4:latest)
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
ollama pull gemma4:latest

# Env (never commit secrets)
cp .env.example .env
# Defaults for this fork:
#   LLM_PROVIDER=compatible
#   LLM_MODEL=gemma4:latest
#   OPENAI_COMPATIBLE_BASE_URL=http://127.0.0.1:11434/v1
#   OPENAI_COMPATIBLE_API_KEY=ollama
# Mail (Hetzner / ALAI names):
#   VITO_MAIL=imap
#   VITO_MAIL_USER=…
#   VITO_MAIL_PASSWORD=…
#   VITO_MAIL_ADDRESS=…
#   VITO_MAIL_IMAP_HOST=mail.your-server.de
#   VITO_MAIL_IMAP_PORT=143
#   VITO_MAIL_SMTP_HOST=mail.your-server.de
#   VITO_MAIL_SMTP_PORT=587
#   VITO_MAIL_ALLOWLIST=…
# Optional: VITO_LOAD_ALAI_ENV=1 to reuse ~/Documents/ALAI/.env.local
# NauSYS: VITO_NAUSYS=mock (default) or live + NAUSYS_*

pnpm install --frozen-lockfile
pnpm start
```

Open the printed `http://localhost:4310/#access=…` once (token also in `.local/access-key`).

### Operator path

1. **Chat** — natural language; agent stages drafts via `vito_stage_draft` (cannot free-send).
2. **Booking** (sidebar) — sync IMAP, review staged drafts, **Approve+Send** or Reject.
3. Multi-step web work uses Nod’s built-in browser tools.
4. NauSYS free-yacht reads are mock unless `VITO_NAUSYS=live`.

## Upstream vs this fork

| Area          | Upstream Nod    | This fork                                 |
| ------------- | --------------- | ----------------------------------------- |
| Branding      | Nod / pink      | Vito / sea accent                         |
| Default model | OpenAI-oriented | Ollama `gemma4:latest`                    |
| Mail          | Gmail/Composio  | Built-in IMAP/SMTP + Booking Approve+Send |
| NauSYS        | —               | Read-only adapter                         |
| Skill         | Generic inbox   | `src/runtime/skills/vito-charter/`        |

## Hard rules

- Never send without Booking **Approve+Send** (`confirm` must match exactly).
- Never write to NauSYS.
- No WordPress/Hostinger mutations.
- Secrets only in env / `.env.local`.
