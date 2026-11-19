// "Tick all" / "Clear" buttons on the document checklist.
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-check]');
  if (!b) return;
  const on = b.dataset.check === 'all';
  b.closest('form').querySelectorAll('input[type=checkbox][name=doc]:not(:disabled)').forEach((c) => { c.checked = on; });
});
