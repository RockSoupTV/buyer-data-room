## WINGATE 3-VIEW CHECKLIST + MANIFEST REFRESH (Nov 25, 2026)
- Wingate now splits into three selectable view folders in the checklist and Alfred prompt:
  - `Wingate Data Room – General` (`1ToaID-zX2Zkus6ISw1G-QPA8HdmIA0qy`, includes `Environmental Reports`, `Fiber Optics`, `Toxicology Reports`, `Comprehensive Agreement`, and root surveys/maps)
  - `Wingate Data Room – South 20 Acres` (`1uNW-pjZqjvfPe5yA0XruZepZdL_s2oSF`, 7 files)
  - `Wingate Data Room – North 40 Acres` (`1n8sHtrrcIiJlj_wR6beVBxoyWLEvgXVn`, 3 files)
- `src/projects.js` defines `viewFolders` for `wingate`; `scripts/build-manifest.js` builds a synthetic root node (`synthetic: true`) so `src/sales-views.js` renders the 3 view folders directly as top-level checkable sets and `src/sales.js` emits Wingate view-scoped Alfred instructions (plus a note to skip `PENDING - City-signed Second Amendment (awaiting City Clerk)`).
- `manifest/projects.json` rebuilt from fresh Drive listings (`npm run manifest -- --from-raw ...`).
- Render `buyer-data-room` (`srv-dbvlfcbl550s7387l4vg`) has `autoDeploy: false` on `main`, so trigger a manual deploy on Render after pushing. Free Postgres `buyer-data-room-db` (`dpg-dbvleje1egvs73alc750-a`) expires Dec 19, 2026.

# STATUS: Buyer Data Room (local test version), Nov 19, 2026

**Build status: LOCAL TEST VERSION WORKING. All 20 automated tests pass on SQLite and on the Postgres driver. Not deployed.**
Nothing was deployed to Render, no Render changes, no GitHub repo created or pushed, no money spent,
no real email sent, no real Google Drive touched. The old Life App was not touched.

## DEMO DEPLOYED (Nov 19, 2026, approved by Brian by voice)
- Live (test mode, pretend data only): https://buyer-data-room.onrender.com
- Render web service buyer-data-room (srv-dbvlfcbl550s7387l4vg), plan free, Ohio. Sleeps after 15 min idle (~1 min first load).
- Render Postgres buyer-data-room-db (dpg-dbvleje1egvs73alc750-a), plan free, Ohio. EXPIRES Dec 19, 2026 (free DBs last 30 days).
- Created by Render Blueprint buyer-data-room-demo (exs-dbvlf9o8v5cc73b1nsf0, autoSync off) from render.demo.yaml.
- Repo: https://github.com/RockSoupTV/buyer-data-room (private).
- Mode: NODE_ENV=production + DEMO_MODE=1, STORAGE=local (mock Drive), MAIL=console (no email). /dev/outbox is locked by OUTBOX_PASSWORD (HTTP Basic); password in DEPLOY-SECRETS.txt (box only, chmod 600).
- Free-tier caveat: mock Drive files and the outbox live on the service's temporary disk, so they reset whenever the service sleeps or restarts; rooms in Postgres survive but their mock document copies do not. Fine for a demo; real Drive fixes this.
- Verified on the live URL with a scripted HTTP walk-through (all steps pass): /workspace/dr-verify/.

## REP CONFIRMATION + BRIAN'S JOBS (Nov 19, 2026, 5:44 PM; greeting 5:47 PM)
- Step 1 reads "Welcome. Let's set up a data room." with the box labelled "Client's name" (addresses the rep).
- Rep confirmation shows only "<Client> data room" + "Message sent to Brian. Please text or call him to make sure he's on it." No prompt, no Copy. Keys/404 unchanged.
- Admin tab "Prompt for Data Room" renamed "Brian's Jobs": list of jobs (name, project, time); tap to open prompt + Copy + Delete (soft-hide).
  Paths: /admin/prompts and alias /admin/brians-jobs. NOT /admin/jobs: that path is already the demo flow's staff Jobs page.
- /admin/requests still shows prompt + Copy.

## CLIENT NAME FIRST (Nov 19, 2026, 5:32 PM)
- Step 1 of the rep flow (/, /start, /s/<token>) is an empty client-name box with a static "data room" label after it.
  Then project picker, then checklist (client name carried via ?client= and prefilled), submit, confirmation.
  Picker/checklist without a client name go back to step 1. Stored room name format unchanged ("<Client> DataRoom").

## PUBLIC SALES FLOW (Nov 19, 2026, 5:26 PM, Brian by voice)
- The rep flow is now public at the site root: https://buyer-data-room.onrender.com/ (alias /start). No login, token or password.
  The old secret link /s/<SALES_LINK_TOKEN> still works. Confirmation pages need an unguessable ?k= key (not enumerable).
- Submit limits per IP: 10 per 10 minutes, 40 per hour (+ CSRF). Admin pages unchanged and still behind OUTBOX_PASSWORD.
- MOVED: "/" used to redirect to /staff/login (or /app when signed in). The team now goes to /staff/login or /app directly.

## SALES LINK (Nov 19, 2026, Brian by voice)
- No-login path behind an unguessable link: /s/<SALES_LINK_TOKEN> (token only in Render env + DEPLOY-SECRETS.txt).
- Landing (The Hill, Wingate = example, Domes) -> DataRoom -> pick project (Wingate preselected) -> checklist of the REAL Drive folder/file names
  (manifest/projects.json, read-only snapshot; the chosen project open first, extras below: Sheridan, Zyscovich, DUE-DILIGENCE CHECKLIST, The hill logo)
  -> tick whole folders or single files -> client company (room = "<Company> DataRoom"), optional rep name + note -> saved to Postgres -> confirmation page.
- Nothing is assembled, stored, uploaded or emailed. No Drive API in the app. Brian reads requests at /admin/requests (copyable plain-text summary each)
  and /admin/requests.json[?since_id=N], both behind OUTBOX_PASSWORD (HTTP Basic). Every item carries its Drive id + link.
- Confirmation page ends with a ready-to-paste plain-text prompt for Alfred (Copy to clipboard + select-all box). Same prompt per request on /admin/requests.
- /admin/prompts ("Prompt for Data Room" tab): each prompt with Copy and Delete (POST, CSRF, password, confirm dialog). Delete sets prompt_deleted_at and hides
  it from that tab only; /admin/requests and the JSON keep the request unchanged.
- Refresh the manifest: save Drive listings and run `npm run manifest -- --from-raw <dirs>`, or `--live` with read-only Google credentials; commit; redeploy.

## Done
- Hobson's starter code (data-room-code.txt, Nov 19 email) split into files and fixed:
  - Needed Node 22.13+ (node:sqlite, pdfjs-dist 6, googleapis). Local Node 22 at /workspace/tools/node22.
  - File had mixed text encoding (broken "·" characters, broken watermark character filter). Fixed.
  - No signed-NDA PDF download existed. Added (`/admin/acceptances/:id/pdf`).
  - Watermark had email/company only. Now name + email + company + time on every page.
  - Missing server.js, public/ (CSS, pdf.js viewer, checklist, confirm), seed, tests, Render plan, .env.example. All added.
- Database: one async interface with two drivers. SQLite now; set DATABASE_URL and it runs on Postgres (same SQL, tested against a Postgres emulator).
- **Key change, Drive WRITE access**: Drive adapter interface with
  - a real Google Drive implementation (googleapis, full `drive` scope): index job folders, create a per-buyer folder, copy ticked files (no-download for readers), share view-only with the one buyer after the NDA (no Google notification email), unshare on revoke/expiry;
  - a mock Drive on local disk used by the test version.
  - Buyers are always served the room's own copies through the watermarked viewer, never a Drive link.
- Test mode email: nothing is sent. Codes and invites go to data/outbox.jsonl, the console and `/dev/outbox`.
- Responsive layout (phone, tablet, desktop), test-version banner on every page.

## Test results
`npm test`: 20/20 pass. `npm run test:pg`: 20/20 pass. The tests cover:
team sign-in by code (wrong, reused and unknown-email cases); salesperson builds a pending room; buyer cannot see a pending room; a salesperson cannot approve; Brian approves (Drive folder plus only the ticked copies, no buyer access yet, invite in the outbox with no Drive link); buyer with the wrong email gets nothing; buyer code; no documents before details and NDA; NDA rejected without the tick or with the wrong name; NDA record saved (name, email, company, typed name, time, IP, browser, version, hash); Drive shared with only that buyer; buyer sees only their files; watermark text checked in the PDF; stranger blocked; activity log; CSV export (admin only); signed NDA PDF; revoke (buyer cut off instantly, Drive share removed); reject; 5-try code lockout; expiry sweep; CSRF; DRIVE_SHARE_WITH_BUYER=never; real Drive adapter calls checked against a fake Google client; Postgres SQL translation.

## Screenshots (/workspace/data-room/screenshots/)
01 team sign-in, 02 salesperson checklist, 03 admin pending list, 04 approve screen, 05 test outbox,
06 buyer phone email step, 07 buyer phone NDA, 08 buyer phone room, 09 watermarked viewer,
10 admin room after NDA (Drive and NDA sections), 11 activity log, 12 NDA record,
13-signed-nda-sample.pdf, 14 admin after revoke, 15 buyer phone after revoke.

## How to run
    cd /workspace/data-room && export PATH=/workspace/tools/node22/bin:$PATH
    npm run demo        # http://localhost:3000 ; codes at /dev/outbox
    npm test && npm run test:pg
    npm run screenshots

## Still missing / not done (on purpose)
- Not deployed (needs Brian's yes): Render web service plus smallest Postgres (render.yaml is a plan only), Resend account, Google OAuth client.
- Not tested against real Google Drive or real Resend (no credentials, and that was off-limits).
- NDA text is Hobson's DRAFT v0.1 (pending attorney review), not the final NDA.
- Watermarking covers PDFs, PNG/JPEG and Google Docs/Sheets/Slides (exported to PDF). Word/Excel files show as "not viewable, upload a PDF version".
- Rate limits are in-memory (fine for one server).
- Check the old Render cleanup is done before any deploy (Brian's Render sign-in was still pending).

## What Brian still needs to provide
1. **The 3 salespeople's emails** (and names).
2. **Which Google account owns the job folders.** The Wingate DATA Room folder looks to be in rocksoupagency@gmail.com. To grant write access, the simplest path for a personal Gmail:
   create a Google Cloud project, turn on the Drive API, set up an OAuth consent screen (published, so the token doesn't expire after 7 days), make an OAuth client, then sign in once as rocksoupagency@gmail.com with the `https://www.googleapis.com/auth/drive` scope to get a refresh token (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN). Also make a "Buyer Rooms" folder outside the job folders and send its ID (GOOGLE_ROOMS_PARENT_FOLDER_ID), plus each job's folder link.
   (A service account only works if the folders move to a Google Workspace shared drive.)
3. **Decide on Drive sharing:** after_nda (the buyer also gets view-only Drive access to their copies, with download off, but Drive shows them without the watermark) or never (buyers only use the watermarked viewer; safer). Default is after_nda, as he asked. Note: Drive can't share without a notification email to an address that has no Google account. In that case the share is skipped and logged, and the viewer still works.
4. **DNS for rocksoup.tv** for Resend: Resend shows the exact records when the domain is added (usually an SPF TXT and MX on a `send` subdomain, a DKIM TXT `resend._domainkey`, and an optional DMARC TXT). Plus the sender address (e.g. rooms@rocksoup.tv) and the web address for the app (e.g. rooms.rocksoup.tv, a CNAME to Render).
5. **Resend API key** (free tier).
6. **Room expiry policy:** the default is 30 days (DEFAULT_ROOM_DAYS), and Brian can change it per room at approval (1 to 365).
7. **The final NDA text and the build plan** (the "DRAFT Buyer NDA for Data Room" and "Buyer Data Room: Build Plan" Claude Docs Hobson mentioned), ideally attorney-reviewed.
8. **Each other job's NDA company** (legal name and state). Wingate = Fort Lauderdale Studio Initiative LLC (state needed).
9. His yes before any Render spending (about $7/month for the web service plus $6/month for Postgres) and before any real buyer is emailed.
