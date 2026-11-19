// Sales DataRoom builder: a ticked folder covers everything inside it (children are ticked and
// locked); live count of selected files; live "<Company> DataRoom" name.
(() => {
  const form = document.getElementById('builder');
  if (!form) return;
  const filesIn = (details) => details.querySelectorAll('.children input[type=checkbox]:not([data-folder])').length;
  function coveredByFolder(k) {
    let d = k.closest('details.folder');
    if (k.dataset.folder !== undefined) d = d.parentElement.closest('details.folder');
    while (d) { if (d.querySelector(':scope > summary input[data-folder]').checked) return true; d = d.parentElement.closest('details.folder'); }
    return false;
  }
  function sync() {
    form.querySelectorAll('input[name=item]').forEach((k) => { if (coveredByFolder(k)) { k.checked = true; k.disabled = true; } else k.disabled = false; });
    let files = 0, items = 0;
    form.querySelectorAll('input[name=item]:checked:not(:disabled)').forEach((b) => { items++; files += b.dataset.folder !== undefined ? filesIn(b.closest('details')) : 1; });
    const out = form.querySelector('[data-selcount]');
    if (out) out.textContent = items ? `${items} ticked · ${files} file${files === 1 ? '' : 's'}` : 'Nothing ticked yet';
  }
  form.addEventListener('change', (e) => {
    const box = e.target;
    if (box.matches('input[data-folder]') && !box.checked) box.closest('details').querySelectorAll('.children input[type=checkbox]').forEach((k) => { k.checked = false; k.disabled = false; });
    sync();
  });
  const company = form.querySelector('[data-company]');
  const name = form.querySelector('[data-roomname]');
  company?.addEventListener('input', () => { const c = company.value.replace(/\s+/g, ' ').trim(); name.textContent = c ? (/data\s*room$/i.test(c) ? c.replace(/\s*data\s*room$/i, ' DataRoom') : `${c} DataRoom`) : '<Company> DataRoom'; });
  sync();
})();
