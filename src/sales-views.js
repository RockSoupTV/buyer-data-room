// Pages for the no-login sales path and Brian's request list.
import { html } from './html.js';
import { layout, fmt } from './views.js';

const csrfField = (csrf) => html`<input type="hidden" name="_csrf" value="${csrf}">`;
const page = (o) => layout({ ...o, user: null });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export const notFound = ({ csrf }) => page({ title: 'Not found', csrf, body: html`<h1>Not found</h1><p>There is nothing here.</p>` });
export const message = ({ csrf, title, text }) => page({ title, csrf, body: html`<h1>${title}</h1><p>${text}</p>` });

const projectMeta = (p) => (p.placeholder ? 'Folder list not loaded yet' : [p.counts.folders ? plural(p.counts.folders, 'folder') : '', plural(p.counts.files, 'file')].filter(Boolean).join(' · '));

const withClient = (url, client) => (client ? `${url}?client=${encodeURIComponent(client)}` : url);

// Step 1 of the rep flow: an empty client-name box with a static "data room" label after it.
export const home = ({ csrf, base, error, client = '' }) => page({ title: 'New data room', csrf, body: html`
  <h1>Welcome. Let's set up a data room.</h1>
  <p class="muted">Type your client's name, pick the project, then tick what they need. Brian gets the request.</p>
  ${error ? html`<p class="error">${error}</p>` : ''}
  <form method="get" action="${base}/dataroom" class="card" id="client-step">
    <label for="client">Client's name</label>
    <div class="client-row"><input id="client" name="client" required minlength="2" maxlength="80" value="${client}" autocomplete="off" autofocus data-client><span class="dr-label">data room</span></div>
    <button>Next</button></form>` });

export const pickProject = ({ csrf, base, home = base || '/', client, projects }) => page({ title: 'New data room', csrf, body: html`
  <p><a href="${home}">&larr; Change client</a></p>
  <h1>${client} data room</h1><p>Which project is it for?</p>
  <form method="get" action="${base}/dataroom" class="card">
    <input type="hidden" name="client" value="${client}">
    <div class="choices">${projects.map((p) => html`
      <label class="choice ${p.featured ? 'featured' : ''}"><input type="radio" name="project" value="${p.slug}" ${p.featured ? 'checked' : ''}>
        <span><b>${p.name}</b>${p.featured ? html` <span class="badge b-approved">Example</span>` : ''}<br><span class="muted small">${projectMeta(p)}</span></span></label>`)}
    </div>
    <button>Next</button></form>` });

function folderNode(f, checked, { open = false, root = false } = {}) {
  return html`<details class="folder ${root ? 'section' : ''}" ${open ? 'open' : ''}><summary><label class="check frow" title="Tick to include the whole folder">
      <input type="checkbox" name="item" value="${f.key}" data-folder ${checked.has(f.key) ? 'checked' : ''}>
      <span class="fname">${f.name}</span></label><span class="muted small count">${plural(f.fileTotal, 'file')}</span></summary>
    <div class="children">${f.folders.map((s) => folderNode(s, checked))}${f.files.map((x) => fileNode(x, checked))}</div></details>`;
}
const fileNode = (x, checked) => html`<label class="check file"><input type="checkbox" name="item" value="${x.key}" ${checked.has(x.key) ? 'checked' : ''}><span>${x.name}</span></label>`;
const sectionNode = (sec, checked, open) => (sec.placeholder
  ? html`<p class="note">${sec.name}: folder list not loaded yet.</p>`
  : folderNode(sec.tree, checked, { open, root: true }));

export const builder = ({ csrf, base, project, extras, form, error }) => {
  const checked = new Set(form.item || []);
  return page({ title: `${project.name} DataRoom`, csrf, body: html`
  <p><a href="${withClient(`${base}/dataroom`, form.company)}">&larr; Change project</a></p>
  <h1>${project.name}: new DataRoom</h1>
  <p class="muted">Tick a whole folder or single files. Tap a folder name to open it.</p>
  ${error ? html`<p class="error">${error}</p>` : ''}
  <form method="post" action="${base}/dataroom/${project.slug}" class="card" id="builder">${csrfField(csrf)}
    <label>Client<input name="company" required maxlength="80" value="${form.company || ''}" autocomplete="off" data-company></label>
    <p class="roomname">DataRoom name: <b data-roomname>${form.company ? `${String(form.company).trim()} DataRoom` : '<Company> DataRoom'}</b></p>
    <h2>${project.name} files</h2>
    <div class="tree">${sectionNode(project, checked, true)}</div>
    ${extras.length ? html`<h2>Extras <span class="muted small">(optional, from other folders)</span></h2>
    <div class="tree">${extras.map((x) => sectionNode(x, checked, false))}</div>` : ''}
    <label>Your name (optional)<input name="rep_name" maxlength="80" value="${form.rep_name || ''}" autocomplete="name"></label>
    <label>Note for Brian (optional)<textarea name="note" maxlength="1000" rows="2">${form.note || ''}</textarea></label>
    <div class="sticky-submit"><span class="muted small" data-selcount>Nothing ticked yet</span><button>Send to Brian</button></div>
  </form>
  <script src="/static/sales.js"></script>` });
};

const itemHtml = (i, links) => {
  const label = i.type === 'folder' ? html`<b>Folder:</b> ${i.wholeSection ? html`${i.sectionName} (everything)` : i.path}` : i.name;
  return html`<li>${links ? html`<a href="${i.url}" target="_blank" rel="noopener noreferrer">${label}</a>` : label}${i.type === 'folder' ? html` <span class="muted small">(${plural(i.fileCount, 'file')})</span>` : ''}
    <div class="muted small">${i.sectionName}${i.type === 'file' && i.path ? html` / ${i.path}` : ''}</div></li>`;
};

const promptBox = (id, prompt, rows = 14) => html`<div class="prompt">
    <textarea class="summary" id="${id}" rows="${rows}" readonly data-selectall>${prompt}</textarea>
    <button type="button" data-copy="${id}">Copy to clipboard</button>
    <span class="muted small">If the button doesn't work, tap the box, select all and copy.</span></div>`;

// Rep confirmation: heading + one message. The Alfred prompt is admin-only (never shown to reps).
export const done = ({ csrf, row }) => page({ title: 'Message sent', csrf, body: html`
  <h1>${row.company} data room</h1>
  <p class="ok done-msg">Message sent to Brian. Please text or call him to make sure he's on it.</p>` });

const adminTabs = (active) => html`<p class="tabs"><a href="/admin/requests" class="${active === 'requests' ? 'on' : ''}">Requests</a><a href="/admin/prompts" class="${active === 'prompts' ? 'on' : ''}">Brian's Jobs</a></p>`;

// "Brian's Jobs": one line per job (name, project, time); tap a job to open its prompt with Copy + Delete.
export const prompts = ({ csrf, rows, flash }) => layout({ title: "Brian's Jobs", csrf, wide: true, user: null, body: html`
  ${adminTabs('prompts')}
  <h1>Brian's Jobs</h1>
  <p class="muted">Newest first. Tap a job to open its prompt, then Copy it to Alfred. Delete removes the job from this list only; the request stays on the Requests tab.</p>
  ${flash ? html`<p class="ok">${flash}</p>` : ''}
  ${rows.length ? html`<div class="jobs">${rows.map((r) => html`<details class="card job" id="p-${r.id}">
    <summary><b class="job-name">${r.company} data room</b> <span class="muted small">${r.project_name} · ${fmt(r.created_at)}</span></summary>
    <p class="muted small">Request #${r.id}${r.rep_name ? html` · from ${r.rep_name}` : ''}</p>
    <textarea class="summary" id="prompt-${r.id}" rows="10" readonly data-selectall>${r.prompt}</textarea>
    <div class="row"><button type="button" data-copy="prompt-${r.id}">Copy</button>
      <form method="post" action="/admin/prompts/${r.id}/delete" class="inline" data-confirm="Delete the job ${r.company} data room (request #${r.id})? This can't be undone. The request itself stays on the Requests tab.">${csrfField(csrf)}<button class="danger">Delete</button></form></div>
  </details>`)}</div>` : html`<p class="muted">No jobs.</p>`}
  <script src="/static/copy.js"></script>` });

export const requests = ({ csrf, rows }) => layout({ title: 'DataRoom requests', csrf, wide: true, user: null, body: html`
  ${adminTabs('requests')}
  <h1>DataRoom requests</h1>
  <p class="muted">Every request from the sales link, newest first. Item links open the source in Google Drive. JSON: <a href="/admin/requests.json">/admin/requests.json</a></p>
  ${rows.length ? rows.map((r) => html`<div class="card req">
    <h2>#${r.id} ${r.room_name}</h2>
    <p class="muted small">${r.project_name} · ${r.company}${r.rep_name ? html` · from ${r.rep_name}` : ''} · ${fmt(r.created_at)} · ${plural(r.items.length, 'item')}, ${plural(r.file_count, 'file')}</p>
    ${r.note ? html`<p class="note">${r.note}</p>` : ''}
    <ul class="list sel">${r.items.map((i) => itemHtml(i, true))}</ul>
    <h3>Prompt for Alfred</h3>
    ${promptBox(`prompt-${r.id}`, r.prompt, 10)}
    <details><summary>Plain-text summary</summary>
      <textarea class="summary" id="sum-${r.id}" rows="8" readonly>${r.summary}</textarea>
      <button type="button" class="secondary" data-copy="sum-${r.id}">Copy summary</button></details>
  </div>`) : html`<p class="muted">No requests yet.</p>`}
  <script src="/static/copy.js"></script>` });
