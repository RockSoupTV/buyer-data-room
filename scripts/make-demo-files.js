// Writes pretend sample documents for the "Demo Job" into demo-files/demo-job.
// Everything here is fake. No real deal data.
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

async function makePdf(file, title, pages) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  pages.forEach((lines, i) => {
    const p = pdf.addPage([612, 792]);
    p.drawText(title, { x: 54, y: 720, size: 22, font: bold, color: rgb(0.1, 0.15, 0.3) });
    p.drawText(`PRETEND DOCUMENT FOR TESTING - page ${i + 1}`, { x: 54, y: 694, size: 10, font, color: rgb(0.5, 0.5, 0.5) });
    lines.forEach((l, j) => p.drawText(l, { x: 54, y: 650 - j * 22, size: 13, font }));
  });
  fs.writeFileSync(file, await pdf.save());
}

export async function makeDemoFiles(root) {
  const base = path.join(root, 'demo-job');
  fs.mkdirSync(path.join(base, 'Financials'), { recursive: true });
  fs.mkdirSync(path.join(base, 'Site'), { recursive: true });
  await makePdf(path.join(base, 'Offering Memorandum.pdf'), 'Demo Studio Campus', [
    ['Offering Memorandum (pretend)', 'Asking price: $12,500,000 (fake)', 'Two sound stages, 40,000 sq ft (fake)'],
    ['Investment highlights (pretend)', '1. Example highlight', '2. Example highlight'],
  ]);
  await makePdf(path.join(base, 'Financials', 'Rent Roll 2026.pdf'), 'Rent Roll 2026', [['Tenant A - $10,000/mo (fake)', 'Tenant B - $8,500/mo (fake)']]);
  await makePdf(path.join(base, 'Financials', 'Operating Statement.pdf'), 'Operating Statement', [['NOI 2025: $900,000 (fake)', 'Expenses: $310,000 (fake)']]);
  await makePdf(path.join(base, 'Site', 'Site Plan.pdf'), 'Site Plan', [['Parcel A: 4.2 acres (fake)', 'Zoning: example']]);
  // A file the viewer cannot show, so the "upload a PDF version" path is visible.
  fs.writeFileSync(path.join(base, 'Site', 'Survey notes.docx'), 'not a real docx');
  return base;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = await makeDemoFiles(path.resolve(process.env.LOCAL_STORAGE_ROOT || './demo-files'));
  console.log(`Demo files written to ${dir}`);
}
