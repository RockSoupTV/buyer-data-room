// Email senders.
// - "resend": sends through Resend's HTTP API (production).
// - "console": writes each message to DATA_DIR/outbox.jsonl instead of sending (local testing).
import fs from 'node:fs';
import path from 'node:path';

export function makeMailer(config) {
  if (config.mail === 'resend') return new ResendMailer(config);
  if (config.mail === 'console') return new OutboxMailer(config);
  throw new Error(`Unknown MAIL "${config.mail}" (use resend or console)`);
}

// TEST MODE: nothing is sent. Each message is appended to DATA_DIR/outbox.jsonl, printed to the
// console, and shown at /dev/outbox so a tester can read codes and invites.
class OutboxMailer {
  constructor(config) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    this.file = path.join(config.dataDir, 'outbox.jsonl');
    this.quiet = Boolean(config.quietOutbox);
  }
  async send(msg) {
    const entry = { at: new Date().toISOString(), ...msg };
    fs.appendFileSync(this.file, JSON.stringify(entry) + '\n');
    if (!this.quiet) console.log(`[outbox] to=${msg.to} subject="${msg.subject}" (not sent; test mode)`);
    return { id: `outbox-${Date.now()}` };
  }
  readOutbox() {
    if (!fs.existsSync(this.file)) return [];
    return fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }
}

export class ResendMailer {
  constructor(config) {
    if (!config.resendApiKey) throw new Error('RESEND_API_KEY is required for MAIL=resend');
    if (!config.mailFrom) throw new Error('MAIL_FROM is required for MAIL=resend');
    this.key = config.resendApiKey;
    this.from = config.mailFrom;
    this.url = config.resendApiUrl || 'https://api.resend.com/emails';
  }
  async send({ to, subject, text, html }) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [to], subject, text, html }),
    });
    if (!res.ok) throw new Error(`Email send failed (${res.status}): ${await res.text()}`);
    return res.json();
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function wrap(title, lines) {
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1d2433;max-width:560px">
<h2 style="font-size:18px;margin:0 0 12px">${esc(title)}</h2>${lines.map((l) => `<p style="margin:0 0 12px">${l}</p>`).join('')}
<p style="margin:16px 0 0;color:#6b7280;font-size:12px">This message is confidential and intended only for the recipient.</p></div>`;
  return html;
}

export const templates = {
  staffCode(code) {
    return {
      subject: `Your data room sign-in code: ${code}`,
      text: `Your sign-in code is ${code}. It expires in 10 minutes. If you didn't ask for it, ignore this email.`,
      html: wrap('Your sign-in code', [`<b style="font-size:24px;letter-spacing:4px">${esc(code)}</b>`, 'It expires in 10 minutes. If you didn\'t ask for it, ignore this email.']),
    };
  },
  buyerCode(code, projectName) {
    return {
      subject: `Your access code for ${projectName}: ${code}`,
      text: `Your access code for the ${projectName} data room is ${code}. It expires in 10 minutes. If you didn't ask for it, ignore this email.`,
      html: wrap(`Access code for ${projectName}`, [`<b style="font-size:24px;letter-spacing:4px">${esc(code)}</b>`, 'It expires in 10 minutes. If you didn\'t ask for it, ignore this email.']),
    };
  },
  invite({ buyerName, projectName, disclosingParty, link, expiresAt }) {
    const exp = new Date(expiresAt).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'long', day: 'numeric', year: 'numeric' });
    return {
      subject: `Confidential materials: ${projectName}`,
      text: `Hi ${buyerName},\n\nYou've been given access to confidential materials for ${projectName}${disclosingParty ? ` from ${disclosingParty}` : ''}.\n\nOpen the data room: ${link}\n\nYou'll get a one-time code at this email address, then confirm your details and accept a non-disclosure agreement before viewing. Access ends ${exp}.\n`,
      html: wrap(`Confidential materials: ${projectName}`, [
        `Hi ${esc(buyerName)},`,
        `You've been given access to confidential materials for <b>${esc(projectName)}</b>${disclosingParty ? ` from ${esc(disclosingParty)}` : ''}.`,
        `<a href="${esc(link)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Open the data room</a>`,
        `You'll get a one-time code at this email address, then confirm your details and accept a non-disclosure agreement before viewing. Access ends ${esc(exp)}.`,
      ]),
    };
  },
  approvalNeeded({ requester, buyerName, buyerCompany, projectName, docCount, link }) {
    return {
      subject: `Approval needed: ${projectName} room for ${buyerName}`,
      text: `${requester} asked for a ${projectName} data room for ${buyerName}${buyerCompany ? ` (${buyerCompany})` : ''} with ${docCount} documents.\n\nReview and approve: ${link}\n`,
      html: wrap('Approval needed', [
        `${esc(requester)} asked for a <b>${esc(projectName)}</b> data room for ${esc(buyerName)}${buyerCompany ? ` (${esc(buyerCompany)})` : ''} with ${docCount} documents.`,
        `<a href="${esc(link)}">Review and approve</a>`,
      ]),
    };
  },
};
