// Stamps every page with the viewer's name, email, company and the date/time, so any
// screenshot or copy traces back to the person who opened it.
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';

// Standard PDF fonts only cover WinAnsi; drop anything they can't draw.
const safe = (s) => String(s).replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");

async function toPdf({ bytes, mimeType }) {
  if (mimeType === 'application/pdf') {
    return PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  }
  const pdf = await PDFDocument.create();
  const img = mimeType === 'image/png' ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  const maxW = 1224, maxH = 1584; // keep big photos to a sensible page size (17x22in at 72dpi)
  const scale = Math.min(1, maxW / img.width, maxH / img.height);
  const w = img.width * scale, h = img.height * scale;
  const page = pdf.addPage([w, h]);
  page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  return pdf;
}

export async function watermark(source, { name, email, company, when }) {
  const pdf = await toPdf(source);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const who = name ? `${name} <${email}>` : email;
  const stamp = safe(`${who}${company ? ` - ${company}` : ''} - ${when}`);
  const footer = safe(`CONFIDENTIAL - viewed by ${who}${company ? ` (${company})` : ''} on ${when} - do not copy or distribute`);

  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.max(10, Math.min(width, height) / 30);
    const textW = font.widthOfTextAtSize(stamp, size);
    // Diagonal tiles across the page.
    for (let y = -height; y < height * 1.5; y += size * 9) {
      for (let x = -width; x < width * 1.5; x += textW + size * 6) {
        page.drawText(stamp, { x, y, size, font, color: rgb(0.55, 0.1, 0.1), opacity: 0.13, rotate: degrees(30) });
      }
    }
    const fSize = Math.max(6, Math.min(9, width / 90));
    page.drawText(footer, { x: 12, y: 8, size: fSize, font, color: rgb(0.45, 0, 0), opacity: 0.85, maxWidth: width - 24 });
  }
  pdf.setTitle('Confidential');
  pdf.setProducer('Buyer Data Room');
  return Buffer.from(await pdf.save());
}
