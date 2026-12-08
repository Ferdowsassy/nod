# Vito Nautika · ALAI on Nod

This fork is **one product**: open Nod and you get Vito’s charter-ops desk — chat, Booking review, Approve+Send, IMAP, and NauSYS reads. There is no separate sidecar UI.

## Run the single app

```bash
cd ~/Documents/nod

# Ollama — Nod needs tools + ≥65536 context (gemma4:latest reports both)
OLLAMA_CONTEXT_LENGTH=65536 ollama serve
ollama pull gemma4:latest
# Fallback if chat tools fail: ollama pull qwen2.5:latest then LLM_MODEL=qwen2.5:latest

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
# Live mail from ALAI desk secrets (preferred on this Mac):
#   VITO_LOAD_ALAI_ENV=1
# Or copy VITO_MAIL_* into .env / .env.local yourself.
# NauSYS: leave unset/mock unless you need live reads; writes stay blocked.

pnpm install --frozen-lockfile
pnpm start
```

Open the printed `http://localhost:4310/#access=…` once (token also in `.local/access-key`).

### Operator path

1. **Chat** — natural language; agent stages drafts via `vito_stage_draft` (cannot free-send).
2. **Booking** (sidebar → `/booking`) — contact threads (who / subject / last inbound / linked drafts), **Sync inbound mail**, review staged drafts, **Approve+Send** or Reject. Sent drafts stay visible. New inbound / Sync runs a **read-only fleet lookup** (live NauSYS free-yacht when `VITO_NAUSYS=live`, else WordPress export) and stages a concrete reply with yacht, dates, availability/price (or clear not-found) — not a vague “we are checking”. Sync also refreshes existing staged auto-drafts. **CRM Offer** (same path as CRM customer → Offer tab): create the NauSYS option/booking **manually**, paste that number into Booking (or leave `PENDING-NAUSYS`), stage DE/EN HTML via CRM `:8085` `build-offer` (wrapper + yacht snippet + extras tables + offer text), then Approve+Send → CRM `send-offer` (default `VITO_CRM_SEND=simulate`). Nod never invents a free-form offer email and never writes NauSYS. Nothing sends until Approve+Send.
3. Multi-step web work uses Nod’s built-in browser tools.
4. NauSYS free-yacht reads follow `VITO_NAUSYS` (mock unless live); writes stay blocked.

### Live mail check

With `VITO_LOAD_ALAI_ENV=1` and ALAI’s `VITO_MAIL=imap` credentials, Booking should show **Mail on**. Background poll defaults to every 45s (`VITO_MAIL_POLL_SECONDS`; `0`/`off` disables). Sync still works manually. Do not Approve+Send until you intend a real SMTP send to an allowlisted address.

### Model / tools

- Default: `gemma4:latest` (Ollama capabilities include `tools` + vision).
- Keep the loaded context at **65536+** (`OLLAMA_CONTEXT_LENGTH=65536`).
- If Nod’s model check fails or tools never fire, switch `LLM_MODEL=qwen2.5:latest` (also tool-capable on this Mac).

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
- Never write to NauSYS — paste the manual NauSYS option/booking number into the CRM Offer form (`PENDING-NAUSYS` until then).
- No WordPress/Hostinger mutations.
- Secrets only in env / `.env.local`.
- CRM: `VITO_CRM_BASE_URL` / `VITO_CRM_USER` / `VITO_CRM_PASSWORD`; `VITO_CRM_SEND=live` only when you intend CRM mail.
