import { html } from './html.js';

export const fmt = (iso) => (iso ? new Date(iso).toLocaleString('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
}) + ' ET' : '');
export const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric',
}) : '');
const size = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function roomState(room) {
  if (room.status === 'approved' && room.expires_at && room.expires_at < new Date().toISOString()) return 'expired';
  return room.status;
}
const LABEL = { pending: 'Waiting for approval', approved: 'Open', rejected: 'Rejected', revoked: 'Revoked', expired: 'Expired' };
export const badge = (room) => { const s = roomState(room); return html`<span class="badge b-${s}">${LABEL[s]}</span>`; };

let banner = '';
// Shown on every page in the test version so nobody mistakes it for the real thing.
export const setBanner = (text) => { banner = text || ''; };

const csrfField = (csrf) => html`<input type="hidden" name="_csrf" value="${csrf}">`;

export function layout({ title, body, user, csrf, wide = false }) {
  const nav = user ? html`<nav>
      <a href="/app">Rooms</a>
      <a href="/app/rooms/new">New room</a>
      ${user.role === 'admin' ? html`<a href="/admin/jobs">Jobs</a><a href="/admin/activity">Activity</a><a href="/admin/staff">Team</a><a href="/admin/nda">NDA</a>` : ''}
      <form method="post" action="/staff/logout" class="inline">${csrfField(csrf)}<button class="link">Sign out</button></form>
    </nav>` : '';
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title} · Data Room</title><link rel="stylesheet" href="/static/style.css"></head>
<body>${banner ? html`<div class="testbar">${banner}</div>` : ''}<header><div class="bar ${wide ? 'wide' : ''}"><span class="brand">Data Room</span>${nav}</div></header>
<main class="${wide ? 'wide' : ''}">${body}</main></body></html>`;
}

export const message = ({ title, text, user, csrf, back }) => layout({ title, user, csrf, body: html`
  <h1>${title}</h1><p>${text}</p>${back ? html`<p><a href="${back}">Back</a></p>` : ''}` });

// ---------- Staff sign-in ----------
export const staffLogin = ({ csrf, note }) => layout({ title: 'Sign in', body: html`
  <h1>Team sign-in</h1>
  ${note ? html`<p class="note">${note}</p>` : ''}
  <form method="post" action="/staff/login" class="card">${csrfField(csrf)}
    <label>Work email<input type="email" name="email" required autocomplete="email" autofocus></label>
    <button>Email me a code</button></form>` });

export const staffVerify = ({ csrf, email, error }) => layout({ title: 'Enter code', body: html`
  <h1>Check your email</h1>
  <p>If ${email} is on the team list, a 6-digit code is on its way. It expires in 10 minutes.</p>
  ${error ? html`<p class="error">${error}</p>` : ''}
  <form method="post" action="/staff/verify" class="card">${csrfField(csrf)}
    <input type="hidden" name="email" value="${email}">
    <label>Code<input name="code" inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7" required autocomplete="one-time-code" autofocus></label>
    <button>Sign in</button></form>
  <p><a href="/staff/login">Use a different email</a></p>` });

// ---------- Rooms ----------
function roomTable(rooms) {
  if (!rooms.length) return html`<p class="muted">No rooms yet.</p>`;
  return html`<div class="table-wrap"><table><thead><tr><th>Buyer</th><th>Job</th><th>Status</th><th>Requested</th><th>Docs</th></tr></thead><tbody>
    ${rooms.map((r) => html`<tr><td><a href="/app/rooms/${r.id}">${r.buyer_name}</a><div class="muted small">${r.buyer_company} · ${r.buyer_email}</div></td>
      <td>${r.job_name}</td><td>${badge(r)}</td><td>${fmtDay(r.requested_at)}<div class="muted small">${r.requester || ''}</div></td><td>${r.doc_count}</td></tr>`)}
  </tbody></table></div>`;
}

export const dashboard = ({ user, csrf, pending, rooms, flash }) => layout({ title: 'Rooms', user, csrf, wide: true, body: html`
  ${flash ? html`<p class="ok">${flash}</p>` : ''}
  ${user.role === 'admin' ? html`<h1>Waiting for your approval</h1>${pending.length ? roomTable(pending) : html`<p class="muted">Nothing waiting.</p>`}` : ''}
  <h1>${user.role === 'admin' ? 'All rooms' : 'My rooms'}</h1>
  <p><a class="button" href="/app/rooms/new">New buyer room</a></p>
  ${roomTable(rooms)}` });

export const pickJob = ({ user, csrf, jobs }) => layout({ title: 'New room', user, csrf, body: html`
  <h1>New buyer room</h1><p>Pick the job.</p>
  ${jobs.length ? html`<ul class="list">${jobs.map((j) => html`<li><a href="/app/rooms/new?job=${j.id}">${j.name}</a> <span class="muted">${j.project_name}</span></li>`)}</ul>`
    : html`<p class="muted">No jobs are set up yet.${user.role === 'admin' ? html` <a href="/admin/jobs/new">Add a job</a>.` : ''}</p>`}` });

function groupByPath(docs) {
  const groups = new Map();
  for (const d of docs) { const k = d.path || '(main folder)'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(d); }
  return [...groups.entries()];
}

function docChecklist(docs, checkedIds = new Set(), { disabled = false } = {}) {
  if (!docs.length) return html`<p class="muted">This job's folder has no files indexed yet.</p>`;
  return html`<div class="checklist">${groupByPath(docs).map(([folder, list]) => html`
    <fieldset><legend>${folder}</legend>
      ${list.map((d) => html`<label class="check ${d.viewable ? '' : 'dim'}">
        <input type="checkbox" name="doc" value="${d.id}" ${checkedIds.has(d.id) ? 'checked' : ''} ${(!d.viewable || disabled) ? 'disabled' : ''}>
        <span>${d.name}<span class="muted small"> ${size(d.size)}${d.viewable ? '' : ' · not viewable, upload a PDF version'}</span></span></label>`)}
    </fieldset>`)}</div>`;
}

export const newRoom = ({ user, csrf, job, docs, error, form = {} }) => layout({ title: 'New room', user, csrf, body: html`
  <h1>New room: ${job.name}</h1>
  <p class="muted">${job.project_name}${job.last_indexed_at ? html` · files indexed ${fmt(job.last_indexed_at)}` : ''}</p>
  ${error ? html`<p class="error">${error}</p>` : ''}
  <form method="post" action="/app/rooms" class="card">${csrfField(csrf)}
    <input type="hidden" name="job_id" value="${job.id}">
    <h2>Buyer</h2>
    <label>Full name<input name="buyer_name" required maxlength="120" value="${form.buyer_name || ''}"></label>
    <label>Email<input type="email" name="buyer_email" required maxlength="254" value="${form.buyer_email || ''}"></label>
    <label>Company<input name="buyer_company" required maxlength="160" value="${form.buyer_company || ''}"></label>
    <h2>Documents this buyer needs</h2>
    <p class="small"><button type="button" class="link" data-check="all">Tick all</button> · <button type="button" class="link" data-check="none">Clear</button></p>
    ${docChecklist(docs, new Set((form.doc || []).map(Number)))}
    <label>Note for Brian (optional)<textarea name="note" maxlength="1000" rows="2">${form.note || ''}</textarea></label>
    <button>Send to Brian for approval</button>
  </form><script src="/static/checklist.js"></script>` });

function driveSection(drive, roomFiles, storageKind) {
  if (!drive) return html`<p class="muted small">Drive folder: created when Brian approves.</p>`;
  return html`<h2>Drive folder</h2>
  <p class="small">${storageKind === 'gdrive' ? 'Google Drive' : 'Mock Drive (test version)'} folder <span class="mono">${drive.folder_id}</span>, ${roomFiles.length} copied files.
    ${drive.buyer_permission_id ? html`<br>Shared with the buyer (view only) since ${fmt(drive.shared_at)}.` : drive.unshared_at ? html`<br>Buyer share removed ${fmt(drive.unshared_at)}.` : html`<br>Not shared with the buyer${drive.shared_at ? '' : ' (shared only after the NDA is signed)'}.`}</p>`;
}

export function roomDetail({ user, csrf, room, job, docs, roomDocIds, events, acceptance, drive, roomFiles = [], storageKind, baseUrl, flash, error }) {
  const state = roomState(room);
  const isAdmin = user.role === 'admin';
  const link = `${baseUrl}/r/${room.token}`;
  return layout({ title: room.buyer_name, user, csrf, wide: true, body: html`
  ${flash ? html`<p class="ok">${flash}</p>` : ''}${error ? html`<p class="error">${error}</p>` : ''}
  <h1>${room.buyer_name} ${badge(room)}</h1>
  <p>${room.buyer_company} · ${room.buyer_email}</p>
  <p class="muted">Job: ${job.name} (${job.project_name}) · NDA company: ${job.disclosing_party || 'not set'}<br>
    Requested by ${room.requester || 'unknown'} on ${fmt(room.requested_at)}
    ${room.approved_at ? html`<br>Approved by ${room.approver || ''} on ${fmt(room.approved_at)} · access ends ${fmt(room.expires_at)}` : ''}
    ${room.closed_at ? html`<br>${room.status === 'revoked' ? 'Revoked' : 'Rejected'} on ${fmt(room.closed_at)}` : ''}</p>
  ${room.note ? html`<p class="note">Note: ${room.note}</p>` : ''}

  ${isAdmin && state === 'pending' ? html`
    <form method="post" action="/admin/rooms/${room.id}/approve" class="card">${csrfField(csrf)}
      <h2>Check and approve</h2>
      ${job.disclosing_party ? '' : html`<p class="error">This job has no NDA company set. Add it on the job before approving.</p>`}
      <label>Buyer email (the only address that can get in)<input type="email" name="buyer_email" required value="${room.buyer_email}"></label>
      <label>Access ends after (days)<input type="number" name="expires_days" min="1" max="365" value="${room.expires_days}"></label>
      <h3>Documents</h3>${docChecklist(docs, roomDocIds)}
      <div class="row"><button>Approve and send invite</button></div>
    </form>
    <form method="post" action="/admin/rooms/${room.id}/reject" class="inline">${csrfField(csrf)}<button class="secondary">Reject</button></form>` : html`
    <h2>Documents in this room</h2>
    <ul class="list">${docs.filter((d) => roomDocIds.has(d.id)).map((d) => html`<li>${d.path ? html`<span class="muted">${d.path} / </span>` : ''}${d.name}${d.present ? '' : html` <span class="muted">(no longer in Drive)</span>`}</li>`)}</ul>`}

  ${isAdmin && state === 'approved' ? html`
    <div class="row">
      <form method="post" action="/admin/rooms/${room.id}/resend" class="inline">${csrfField(csrf)}<button class="secondary">Resend invite</button></form>
      <form method="post" action="/admin/rooms/${room.id}/revoke" class="inline" data-confirm="Revoke access for this buyer now?">${csrfField(csrf)}<button class="danger">Revoke access</button></form>
    </div>
    <p class="small muted">Room link (only works for ${room.buyer_email}): ${link}</p>` : ''}

  ${acceptance ? html`<h2>NDA</h2><p>Accepted by ${acceptance.typed_name} (${acceptance.email}, ${acceptance.company}) on ${fmt(acceptance.accepted_at)} from ${acceptance.ip}. <a href="/admin/acceptances/${acceptance.id}">View record</a> · <a href="/admin/acceptances/${acceptance.id}/pdf">Download signed NDA (PDF)</a></p>` : ''}
  ${isAdmin ? driveSection(drive, roomFiles, storageKind) : ''}

  <h2>Activity</h2>${eventTable(events)}
  <script src="/static/confirm.js"></script>` });
}

export function eventTable(events) {
  if (!events.length) return html`<p class="muted">No activity yet.</p>`;
  return html`<div class="table-wrap"><table><thead><tr><th>When</th><th>What</th><th>Who</th><th>Detail</th><th>IP</th></tr></thead><tbody>
    ${events.map((e) => html`<tr><td class="nowrap">${fmt(e.at)}</td><td>${e.kind.replace(/_/g, ' ')}</td><td>${e.actor}</td>
      <td>${e.doc_name ? html`${e.doc_name} ` : ''}${e.buyer_name ? html`<a href="/app/rooms/${e.room_id}">${e.buyer_name}</a> ` : ''}${e.detail}</td><td class="small">${e.ip || ''}</td></tr>`)}
  </tbody></table></div>`;
}

// ---------- Admin: jobs ----------
export const jobsList = ({ user, csrf, jobs, storage }) => layout({ title: 'Jobs', user, csrf, wide: true, body: html`
  <h1>Jobs</h1><p><a class="button" href="/admin/jobs/new">Add a job</a></p>
  <div class="table-wrap"><table><thead><tr><th>Job</th><th>NDA company</th><th>Files</th><th>Indexed</th></tr></thead><tbody>
  ${jobs.map((j) => html`<tr><td><a href="/admin/jobs/${j.id}">${j.name}</a><div class="muted small">${j.project_name}${j.active ? '' : ' · inactive'}</div></td>
    <td>${j.disclosing_party || html`<span class="error-text">not set</span>`}</td><td>${j.doc_count}</td>
    <td>${j.index_error ? html`<span class="error-text">Error</span>` : fmt(j.last_indexed_at)}</td></tr>`)}
  </tbody></table></div>
  <p class="small muted">Files come from ${storage === 'gdrive' ? 'Google Drive' : 'a local test folder'}.</p>` });

export const jobForm = ({ user, csrf, job = {}, ndaVersions, error, storage }) => layout({ title: job.id ? 'Edit job' : 'Add job', user, csrf, body: html`
  <h1>${job.id ? `Edit ${job.name}` : 'Add a job'}</h1>${error ? html`<p class="error">${error}</p>` : ''}
  <form method="post" action="${job.id ? `/admin/jobs/${job.id}` : '/admin/jobs'}" class="card">${csrfField(csrf)}
    <label>Job name<input name="name" required maxlength="120" value="${job.name || ''}"></label>
    <label>Project name (shown to buyers and in the NDA)<input name="project_name" required maxlength="200" value="${job.project_name || ''}"></label>
    <label>NDA company (legal name of the disclosing company)<input name="disclosing_party" maxlength="200" value="${job.disclosing_party || ''}"></label>
    <label>State where that company was formed<input name="disclosing_state" maxlength="60" value="${job.disclosing_state || ''}" placeholder="Delaware"></label>
    <label>${storage === 'gdrive' ? 'Google Drive folder ID or link' : 'Local test folder name'}<input name="folder_id" required maxlength="300" value="${job.folder_id || ''}"></label>
    <label>NDA version<select name="nda_version_id">${ndaVersions.map((v) => html`<option value="${v.id}" ${v.id === job.nda_version_id ? 'selected' : ''}>${v.label}</option>`)}</select></label>
    <label class="check"><input type="checkbox" name="active" value="1" ${job.active === 0 ? '' : 'checked'}> <span>Active (salespeople can make rooms)</span></label>
    <button>Save</button></form>` });

export const jobDetail = ({ user, csrf, job, docs, flash }) => layout({ title: job.name, user, csrf, wide: true, body: html`
  ${flash ? html`<p class="ok">${flash}</p>` : ''}
  <h1>${job.name}</h1>
  <p>${job.project_name}<br><span class="muted">NDA company: ${job.disclosing_party || 'not set'}${job.disclosing_state ? `, a ${job.disclosing_state} LLC` : ''} · folder ${job.folder_id}</span></p>
  <div class="row"><a class="button secondary" href="/admin/jobs/${job.id}/edit">Edit job</a>
    <form method="post" action="/admin/jobs/${job.id}/reindex" class="inline">${csrfField(csrf)}<button class="secondary">Re-read the folder now</button></form></div>
  ${job.index_error ? html`<p class="error">Last folder read failed: ${job.index_error}</p>` : html`<p class="muted small">Last read ${fmt(job.last_indexed_at)}. The folder is re-read on its own every few minutes.</p>`}
  <h2>File index (${docs.filter((d) => d.present).length} files)</h2>
  <div class="table-wrap"><table><thead><tr><th>Folder</th><th>File</th><th>Size</th><th>Changed</th><th>Viewable</th></tr></thead><tbody>
  ${docs.filter((d) => d.present).map((d) => html`<tr><td class="muted">${d.path || '(main)'}</td><td>${d.name}</td><td>${size(d.size)}</td><td>${fmtDay(d.modified_time)}</td><td>${d.viewable ? 'Yes' : html`<span class="error-text">No, upload a PDF</span>`}</td></tr>`)}
  </tbody></table></div>` });

export const staffList = ({ user, csrf, staff, flash, error }) => layout({ title: 'Team', user, csrf, body: html`
  ${flash ? html`<p class="ok">${flash}</p>` : ''}${error ? html`<p class="error">${error}</p>` : ''}
  <h1>Team</h1>
  <ul class="list">${staff.map((s) => html`<li>${s.name || s.email} <span class="muted">${s.email} · ${s.role === 'admin' ? 'approver' : 'salesperson'}${s.active ? '' : ' · off'}</span>
    ${s.id !== user.id ? html`<form method="post" action="/admin/staff/${s.id}/toggle" class="inline">${csrfField(csrf)}<button class="link">${s.active ? 'Turn off' : 'Turn on'}</button></form>` : ''}</li>`)}</ul>
  <form method="post" action="/admin/staff" class="card">${csrfField(csrf)}<h2>Add someone</h2>
    <label>Name<input name="name" maxlength="120"></label>
    <label>Email<input type="email" name="email" required></label>
    <label>Role<select name="role"><option value="sales">Salesperson (asks for rooms)</option><option value="admin">Approver (approves rooms, manages jobs)</option></select></label>
    <button>Add</button></form>` });

export const activity = ({ user, csrf, events }) => layout({ title: 'Activity', user, csrf, wide: true, body: html`
  <h1>Activity</h1><p><a href="/admin/acceptances.csv">Download all NDA acceptances (CSV)</a></p>${eventTable(events)}` });

export const ndaPage = ({ user, csrf, versions, current, flash }) => layout({ title: 'NDA', user, csrf, wide: true, body: html`
  ${flash ? html`<p class="ok">${flash}</p>` : ''}
  <h1>NDA versions</h1>
  <p class="muted">Each job uses one version. Editing creates a new version; buyers who already accepted keep the exact text they saw.
  Placeholders: {{DISCLOSING_PARTY}}, {{DISCLOSING_STATE}}, {{PROJECT_NAME}}, {{RECIPIENT_NAME}}, {{RECIPIENT_COMPANY}}, {{RECIPIENT_EMAIL}}.</p>
  <ul class="list">${versions.map((v) => html`<li>${v.label} <span class="muted">${fmt(v.created_at)}</span></li>`)}</ul>
  <form method="post" action="/admin/nda" class="card">${csrfField(csrf)}<h2>New version</h2>
    <label>Label<input name="label" required maxlength="120" placeholder="v1.0 approved by counsel"></label>
    <label>Text<textarea name="body" rows="24" required>${current?.body || ''}</textarea></label>
    <label class="check"><input type="checkbox" name="apply_all" value="1"> <span>Use this version on every job</span></label>
    <button>Save new version</button></form>` });

export const acceptanceRecord = ({ user, csrf, a }) => layout({ title: 'NDA acceptance record', user, csrf, body: html`
  <h1>NDA acceptance record</h1><p><a class="button" href="/admin/acceptances/${a.id}/pdf">Download signed NDA (PDF)</a></p>
  <dl class="record">
    <dt>Typed name (signature)</dt><dd>${a.typed_name}</dd>
    <dt>Name</dt><dd>${a.name}</dd><dt>Email (verified by one-time code)</dt><dd>${a.email}</dd>
    <dt>Company</dt><dd>${a.company}</dd><dt>Disclosing party</dt><dd>${a.disclosing_party}</dd>
    <dt>Project</dt><dd>${a.project_name}</dd><dt>NDA version</dt><dd>${a.nda_label}</dd>
    <dt>Accepted</dt><dd>${fmt(a.accepted_at)} (${a.accepted_at} UTC)</dd>
    <dt>IP address</dt><dd>${a.ip}</dd><dt>Browser</dt><dd class="small">${a.user_agent}</dd>
    <dt>Text fingerprint (SHA-256)</dt><dd class="small mono">${a.rendered_sha256}</dd>
  </dl>
  <h2>Text the buyer accepted</h2><pre class="nda">${a.rendered_text}</pre>` });

// ---------- Buyer ----------
const buyerLayout = (opts) => layout({ ...opts, user: null });

export const buyerEmail = ({ csrf, room, job, error }) => buyerLayout({ title: job.project_name, csrf, body: html`
  <h1>${job.project_name}</h1>
  <p>Confidential materials${job.disclosing_party ? html` from ${job.disclosing_party}` : ''}. Enter the email address this invitation was sent to and we'll email you a one-time code.</p>
  ${error ? html`<p class="error">${error}</p>` : ''}
  <form method="post" action="/r/${room.token}/email" class="card">${csrfField(csrf)}
    <label>Email<input type="email" name="email" required autocomplete="email" autofocus></label>
    <button>Email me a code</button></form>` });

export const buyerVerify = ({ csrf, room, email, error }) => buyerLayout({ title: 'Enter code', csrf, body: html`
  <h1>Check your email</h1>
  <p>If ${email} has access to this room, a 6-digit code is on its way. It expires in 10 minutes. Check spam if you don't see it.</p>
  ${error ? html`<p class="error">${error}</p>` : ''}
  <form method="post" action="/r/${room.token}/verify" class="card">${csrfField(csrf)}
    <input type="hidden" name="email" value="${email}">
    <label>Code<input name="code" inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7" required autocomplete="one-time-code" autofocus></label>
    <button>Continue</button></form>
  <p><a href="/r/${room.token}">Start over</a></p>` });

export const buyerDetails = ({ csrf, room, email, form, error }) => buyerLayout({ title: 'Your details', csrf, body: html`
  <h1>Your details</h1><p>These go on the non-disclosure agreement.</p>
  ${error ? html`<p class="error">${error}</p>` : ''}
  <form method="post" action="/r/${room.token}/details" class="card">${csrfField(csrf)}
    <label>Full name<input name="name" required maxlength="120" value="${form.name}" autocomplete="name"></label>
    <label>Email<input type="email" value="${email}" disabled></label>
    <label>Company<input name="company" required maxlength="160" value="${form.company}" autocomplete="organization"></label>
    <button>Continue to the NDA</button></form>` });

export const buyerNda = ({ csrf, room, text, label, name, error }) => buyerLayout({ title: 'Non-disclosure agreement', csrf, wide: true, body: html`
  <h1>Non-disclosure agreement</h1><p class="muted small">${label}</p>
  ${error ? html`<p class="error">${error}</p>` : ''}
  <pre class="nda">${text}</pre>
  <form method="post" action="/r/${room.token}/nda" class="card">${csrfField(csrf)}
    <label>Type your full name to sign (${name})<input name="typed_name" required maxlength="120" autocomplete="off"></label>
    <label class="check"><input type="checkbox" name="agree" value="1" required> <span>I have read this agreement and agree to it.</span></label>
    <button>I agree</button></form>` });

export const buyerRoom = ({ csrf, room, job, docs, profile }) => buyerLayout({ title: job.project_name, csrf, body: html`
  <h1>${job.project_name}</h1>
  <p class="muted">Signed in as ${profile.name} (${profile.email}). Access ends ${fmtDay(room.expires_at)}. Everything you open is watermarked and logged.</p>
  <ul class="list docs">${docs.map((d) => html`<li><a href="/r/${room.token}/doc/${d.id}">${d.name}</a>${d.path ? html`<div class="muted small">${d.path}</div>` : ''}</li>`)}</ul>
  <form method="post" action="/r/${room.token}/logout" class="inline">${csrfField(csrf)}<button class="link">Sign out</button></form>` });

export const buyerViewer = ({ room, doc }) => layout({ title: doc.name, user: null, wide: true, body: html`
  <p><a href="/r/${room.token}">&larr; All documents</a></p>
  <h1 class="doc-title">${doc.name}</h1>
  <div id="viewer" data-src="/r/${room.token}/doc/${doc.id}/file"><p class="muted" id="viewer-status">Loading…</p></div>
  <script type="module" src="/static/viewer.js"></script>` });

// ---------- Test mode outbox ----------
export const outbox = ({ messages, csrf }) => layout({ title: 'Test outbox', csrf, wide: true, body: html`
  <h1>Test outbox</h1>
  <p class="muted">Test version: no email is sent. Every code and invite the app would send is listed here, newest first.</p>
  ${messages.length ? html`<div class="table-wrap"><table><thead><tr><th>When</th><th>To</th><th>Subject</th><th>Message</th></tr></thead><tbody>
    ${messages.map((m) => html`<tr><td class="nowrap">${fmt(m.at)}</td><td>${m.to}</td><td>${m.subject}</td><td><pre class="mail">${m.text}</pre></td></tr>`)}
  </tbody></table></div>` : html`<p class="muted">Empty.</p>`}` });
