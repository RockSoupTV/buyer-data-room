// "Copy" buttons: copy the text of the element named in data-copy.
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const el = document.getElementById(b.dataset.copy);
  try { await navigator.clipboard.writeText(el.value ?? el.textContent); } catch { el.select?.(); document.execCommand('copy'); }
  const t = b.textContent; b.textContent = 'Copied'; setTimeout(() => { b.textContent = t; }, 1500);
});
