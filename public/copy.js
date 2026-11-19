// "Copy" buttons copy the text of the element named in data-copy, with a select-all fallback.
// Read-only boxes marked data-selectall select everything when tapped.
document.addEventListener('click', async (e) => {
  const sel = e.target.closest('[data-selectall]');
  if (sel) { sel.focus(); sel.select(); return; }
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const el = document.getElementById(b.dataset.copy);
  let ok = false;
  try { await navigator.clipboard.writeText(el.value ?? el.textContent); ok = true; } catch {
    try { el.focus(); el.select(); ok = document.execCommand('copy'); } catch { ok = false; }
  }
  if (!ok) { el.focus(); el.select(); }
  const t = b.textContent; b.textContent = ok ? 'Copied' : 'Selected: press copy'; setTimeout(() => { b.textContent = t; }, 1800);
});
// Forms with data-confirm ask before submitting (e.g. Delete).
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-confirm]');
  if (f && !window.confirm(f.dataset.confirm)) e.preventDefault();
});
