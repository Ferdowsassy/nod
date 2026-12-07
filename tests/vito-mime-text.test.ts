import assert from 'node:assert/strict';
import test from 'node:test';
import { extractReadableEmailText, readableEmailPreview } from '../src/server/vito/mime-text.ts';
import { readableBodyPreview } from '../src/server/vito/threads.ts';

function outlookMultipartBase64(plain: string, html = `<html><body><p>${plain}</p></body></html>`) {
  const boundary = '_000_OutlookBnd_';
  return [
    'Return-Path: <customer@example.com>',
    'Received: from mail-northeuropeazon.outbound.protection.outlook.com',
    'From: Customer <customer@example.com>',
    'To: bookingtest@hetzner.aman.de',
    'Subject: Re: Charter Offer',
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(plain, 'utf8').toString('base64'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html, 'utf8').toString('base64'),
    '',
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

test('decodes Outlook base64 multipart plain reply for Customer wrote quotes', () => {
  const plain = 'I would like this yacht with skipper';
  const raw = outlookMultipartBase64(plain);
  const readable = extractReadableEmailText(raw);
  assert.equal(readable, plain);
  assert.equal(readableBodyPreview(raw, 1200), plain);
  assert.doesNotMatch(readable, /Content-Transfer-Encoding|SSB3b3VsZC/);
});

test('decodes quoted-printable plain parts', () => {
  const raw = [
    'From: Customer <customer@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'Yes I accept=20please book',
  ].join('\r\n');
  assert.equal(extractReadableEmailText(raw), 'Yes I accept please book');
});

test('falls back to html when plain is missing and strips tags', () => {
  const raw = [
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('<p>Need a skipper for Helen Rose</p>', 'utf8').toString('base64'),
  ].join('\r\n');
  assert.equal(extractReadableEmailText(raw), 'Need a skipper for Helen Rose');
});

test('decodes bare base64 body parts from IMAP TEXT fetches', () => {
  const plain = 'I would like this yacht with skipper';
  const bare = Buffer.from(plain, 'utf8').toString('base64');
  assert.equal(extractReadableEmailText(bare), plain);
  assert.equal(readableEmailPreview(bare, 40), plain);
});

test('leaves already-plain inbound text unchanged', () => {
  const plain = 'Hello I wanted to book yolo from 13 April 2027 please advise me';
  assert.equal(extractReadableEmailText(plain), plain);
  assert.equal(readableBodyPreview(plain, 280), plain);
});
