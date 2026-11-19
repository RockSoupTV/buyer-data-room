// View-only PDF viewer. Renders each page of the watermarked PDF to a canvas with pdf.js.
// No download or print button, no text layer; the raw file URL only works with the buyer's session.
import * as pdfjsLib from '/static/vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/static/vendor/pdf.worker.min.mjs';
const box = document.getElementById('viewer');
const status = document.getElementById('viewer-status');

async function render() {
  try {
    const doc = await pdfjsLib.getDocument({
      url: box.dataset.src, withCredentials: true,
      standardFontDataUrl: '/static/vendor/standard_fonts/', cMapUrl: '/static/vendor/cmaps/', cMapPacked: true,
      wasmUrl: '/static/vendor/wasm/',
    }).promise;
    status.textContent = `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`;
    const width = Math.min(box.clientWidth || 800, 1100);
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = width / base.width;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = page.getViewport({ scale: scale * dpr });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width; canvas.height = vp.height;
      canvas.style.width = `${vp.width / dpr}px`;
      canvas.className = 'page';
      box.appendChild(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), canvas, viewport: vp }).promise;
    }
  } catch (e) {
    status.textContent = 'This document could not be opened. Reload the page, or contact the person who sent you the link.';
  }
}
box.addEventListener('contextmenu', (e) => e.preventDefault());
render();
