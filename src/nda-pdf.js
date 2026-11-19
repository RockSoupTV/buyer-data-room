// Signed NDA as a PDF: the exact text the buyer accepted plus the acceptance record
// (typed-name signature, verified email, company, time, IP, browser, NDA version, SHA-256).
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const safe = (s) => String(s ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-')
  .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?');
const etTime = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'long', timeStyle: 'long' });

function wrapLines(text, font, size, maxW) {
  const out = [];
  for (const para of safe(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/)) {
      const tryLine = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(tryLine, size) <= maxW) { line = tryLine; continue; }
      if (line) out.push(line);
      line = word;
      while (font.widthOfTextAtSize(line, size) > maxW) { // very long token
        let cut = line.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > maxW) cut--;
        out.push(line.slice(0, cut)); line = line.slice(cut);
      }
    }
    out.push(line);
  }
  return out;
}

export async function ndaPdf(a) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.Courier);
  const W = 612, H = 792, M = 54, maxW = W - 2 * M;
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  const write = (text, { f = font, size = 10, gap = 3, color = rgb(0.1, 0.1, 0.12) } = {}) => {
    for (const line of wrapLines(text, f, size, maxW)) {
      if (y < M + size) newPage();
      if (line) page.drawText(line, { x: M, y: y - size, size, font: f, color });
      y -= size + gap;
    }
  };

  write('SIGNED NON-DISCLOSURE AGREEMENT', { f: bold, size: 14, gap: 6 });
  write(`${a.project_name} - Disclosing party: ${a.disclosing_party}`, { size: 10, gap: 10 });
  write('ACCEPTANCE RECORD', { f: bold, size: 11, gap: 5 });
  const rows = [
    ['Electronic signature (typed name)', a.typed_name],
    ['Full name', a.name],
    ['Email (verified by one-time code)', a.email],
    ['Company', a.company],
    ['Accepted', `${etTime(a.accepted_at)} (${a.accepted_at} UTC)`],
    ['IP address', a.ip || ''],
    ['Browser', a.user_agent || ''],
    ['NDA version', a.nda_label],
    ['SHA-256 of accepted text', a.rendered_sha256],
    ['Record id / room id', `${a.id} / ${a.room_id}`],
  ];
  for (const [k, v] of rows) { write(`${k}:`, { f: bold, size: 9, gap: 1 }); write(String(v), { f: k.startsWith('SHA') ? mono : font, size: 9, gap: 5 }); }
  y -= 6;
  write('TEXT ACCEPTED BY THE RECIPIENT', { f: bold, size: 11, gap: 6 });
  write(a.rendered_text, { size: 9.5, gap: 3 });
  y -= 10;
  write(`/s/ ${a.typed_name}`, { f: bold, size: 12, gap: 4 });
  write(`Signed electronically by typing the name above and clicking "I agree" on ${etTime(a.accepted_at)}.`, { size: 9 });

  const pages = pdf.getPages();
  pages.forEach((p, i) => p.drawText(safe(`NDA acceptance record ${a.id} - ${a.email} - page ${i + 1} of ${pages.length}`), { x: M, y: 24, size: 7.5, font, color: rgb(0.4, 0.4, 0.45) }));
  pdf.setTitle(safe(`Signed NDA - ${a.project_name} - ${a.name}`));
  pdf.setProducer('Buyer Data Room');
  return Buffer.from(await pdf.save());
}
