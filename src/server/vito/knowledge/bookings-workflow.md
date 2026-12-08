# Bookings workflow

## Happy path (customer inbound → formal offer)

1. **Inbound mail** arrives at the booking mailbox.
2. Desk **sync** imports messages; auto-draft may stage a reply with yacht/dates/price when NauSYS (or fleet export) finds a match.
3. Operator reviews the **staged draft** on Booking.
4. For a formal yacht offer: create the NauSYS option/booking **manually** in NauSYS, copy that number (or keep `PENDING-NAUSYS`).
5. Stage a **CRM offer** (`vito_stage_crm_offer` / Booking UI) with boat, language (de|en), customer, and the NauSYS number.
6. Human presses **Approve+Send** on Booking — that alone may send (mail or CRM send-offer). Chat never sends.

## Short customer replies

Customers often reply with few words (“yes”, “with skipper”). Inherit yacht and dates from the subject / quoted offer. Decode MIME/quoted-printable carefully before quoting the customer.

## What’s new (desk pulse)

When someone asks what is new at Vito / Vitonautika / the charter desk, use `vito_whats_new` (and optionally a fresh `vito_sync_inbound`) then summarise:

- New inbound mail
- Staged drafts waiting for Approve+Send
- Thread activity
- CRM / NauSYS configuration notes (live vs mock)

Do not invent market news or invent bookings that are not in the tools.
