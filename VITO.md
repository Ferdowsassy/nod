# Vito Nautika on Nod

Charter-ops customization lives in [`vito/`](vito/README.md).

- **Nod + Ollama:** `OPENAI_COMPATIBLE_BASE_URL=http://127.0.0.1:11434/v1`, model `gemma4:latest`
- **Mail:** IMAP sync → staged drafts → human **Approve+Send** only (`vito` review desk on `:8787`)
- **NauSYS:** read-only, mock by default
- **Skill:** `src/runtime/skills/vito-charter/`

Upstream Nod is unchanged aside from that skill, `.env.example` hints, and this pointer.
