# Buyer Data Room

Per-buyer confidential data rooms for Brian D'Antoni's deal jobs. Brian keeps each job's files in
Google Drive; a salesperson ticks the documents a buyer needs; Brian approves; the app builds a
private Drive folder for that one buyer; the buyer gets in by one-time email code, signs a
click-to-agree NDA with a typed name, and views watermarked, view-only copies in the browser.

Started by Hobson Wentworth (untested starter code, Nov 19, 2026), finished and tested as a LOCAL
TEST VERSION on Nov 19, 2026. Nothing is deployed. See STATUS.md.

## Run the test version

Needs Node 22.13+ (on the box: `export PATH=/workspace/tools/node22/bin:$PATH`).

    npm install
    npm run demo          # seeds pretend job/people/PDFs, starts http://localhost:3000
    npm test              # end-to-end + adapter tests on SQLite
    npm run test:pg       # same tests on the Postgres driver (in-memory pg-mem emulator)
    npm run screenshots   # headless Chrome walk-through -> screenshots/

Pretend logins (codes appear at http://localhost:3000/dev/outbox, nothing is emailed):
- Admin (stands in for Brian): brian.demo@example.com
- Salesperson: sales1.demo@example.com
- Buyer: buyer.demo@example.com (link is in the invite shown in the outbox)

## Flow
1. Team sign-in by emailed 6-digit code (10 min, 5 tries, single use).
2. Salesperson picks a job, ticks documents from the folder index, enters buyer name/email/company -> pending room. Brian is notified.
3. Brian reviews (can change email, expiry days, documents), then Approve: the app creates a fresh Drive folder for that buyer under GOOGLE_ROOMS_PARENT_FOLDER_ID and copies only the ticked files into it (copies are marked no-download/print/copy for readers). Then the invite email goes out. Reject: nothing is created or sent.
4. Buyer opens the link, enters the invited email (any other email gets nothing), enters the code, confirms name and company, reads the NDA (filled in with the job's NDA company and the buyer's details), types their name and ticks I agree. Stored: name, email, company, typed signature, time, IP, browser, NDA version, SHA-256 of the exact text.
5. After the NDA, the room folder is shared with that buyer's email as view-only (DRIVE_SHARE_WITH_BUYER=after_nda, no Google notification email) or never (=never).
6. Buyer sees only their documents, rendered by pdf.js to canvas, each page watermarked with name, email, company and time (pdf-lib). No Drive links are ever shown.
7. Admin: all rooms, pending approvals, activity log (who opened which file when, IPs), NDA records, signed NDA PDF download, CSV export of all acceptances, instant revoke (ends buyer sessions and removes the Drive share). Expired rooms lose access and their Drive share automatically.

## Layout
- `src/app.js` routes; `src/db.js` SQLite/Postgres driver; `src/security.js` codes, sessions, CSRF, rate limits
- `src/storage/` Drive adapter: `gdrive.js` (real googleapis, write access), `local.js` (mock Drive on disk)
- `src/mail/` Resend sender + test outbox; `src/nda.js` NDA text; `src/nda-pdf.js` signed NDA PDF; `src/watermark.js`
- `src/views.js`, `src/html.js` server-rendered pages; `public/` CSS and the pdf.js viewer
- `scripts/` demo seed, demo files, screenshots; `test/` tests; `render.yaml` deploy plan (not used)

## Public Sales Checklist & Manifest
- Public rep intake at `/` (`/dataroom` -> `/dataroom/:project`) renders `manifest/projects.json` (read-only Drive snapshot) and generates Alfred prompts at `/admin/brians-jobs` / `/admin/requests.json`.
- Wingate uses three view folders (`Wingate Data Room – General`, `Wingate Data Room – South 20 Acres`, `Wingate Data Room – North 40 Acres`) configured via `viewFolders` in `src/projects.js`.
- Rebuild manifest from raw Drive listings: `npm run manifest -- --from-raw <dir>`.
- Note: Render service `buyer-data-room` has `autoDeploy` off on `main` (trigger manual deploy in Render after pushing); free Render Postgres expires Dec 19, 2026.
