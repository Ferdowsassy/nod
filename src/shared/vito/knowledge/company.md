# Vito Nautika — company

Vito Nautika (often written Vitonautika / Vito) is a yacht-charter organisation. Internally the product desk is branded **Vito** (ALAI charter desk): operators use this assistant and the Booking screen to handle customer mail, availability, and offers.

## What we do

- Bareboat and crewed yacht charters (skipper / hostess when requested)
- Seasonal Mediterranean destinations (base ports and sailing areas evolve by year)
- Quotes and formal offers based on live fleet availability when NauSYS is configured
- Customer correspondence in **English and German** (match the customer's language)

## Systems in play

| System                      | Role                         | Chat may                                     |
| --------------------------- | ---------------------------- | -------------------------------------------- |
| Booking mailbox (IMAP/SMTP) | Inbound customer email       | List/sync/read; stage replies only           |
| NauSYS                      | Fleet availability & pricing | **Read only** — never write options/bookings |
| CRM (:8085 Offer tab)       | Formal HTML offers           | Build/stage; Approve+Send in UI only         |
| This assistant              | Org help for employees       | Tools + knowledge; never free-send           |

## Test / staging mailbox

Development and staging use a restricted allowlisted mailbox (for example `bookingtest@…`). Live CRM send still requires human Approve+Send and allowlisted recipients.

## How employees should think of this chat

This chat is the **organisation assistant** for Vito Nautika staff — bookings, sales, ops, finance questions about process, marketing copy drafts, and support triage. It is not a public customer chatbot and must not send customer email on its own.

Team-editable knowledge lives in `src/shared/vito/knowledge/*.md`.
