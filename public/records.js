const monthSelect = document.querySelector('#record-month');
const status = document.querySelector('#records-status');
const content = document.querySelector('#record-content');
const download = document.querySelector('#record-download');
const formulaSelect = document.querySelector('#history-formula');
const fromInput = document.querySelector('#history-from');
const toInput = document.querySelector('#history-to');
const historyStatus = document.querySelector('#history-status');
const historyRows = document.querySelector('#history-rows');
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const date = value => value ? new Date(value).toLocaleString('es-AR') : '—';

async function loadHistory() {
  const params = new URLSearchParams();
  if (formulaSelect.value) params.set('formula', formulaSelect.value);
  if (fromInput.value) params.set('from', fromInput.value);
  if (toInput.value) params.set('to', toInput.value);
  historyStatus.textContent = 'Cargando historial…';
  try {
    const response = await fetch(`/api/history?${params}`, { cache: 'no-store' });
    const history = await response.json();
    if (!response.ok) throw new Error(history.error || 'No se pudo cargar el historial.');
    historyRows.innerHTML = history.length ? history.map(item => `<tr><td><strong>${escape(item.id)}</strong></td><td>${escape(date(item.finishedAt))}</td><td><strong>${escape(item.formulaName)}</strong><small>${escape(item.formulaCode)}</small></td><td>${escape(item.operator)}</td><td>${Number(item.polyolKg).toLocaleString('es-AR', { maximumFractionDigits: 3 })} kg</td><td>Cargado: ${Number(item.isocyanateKg).toLocaleString('es-AR', { maximumFractionDigits: 3 })} kg<br><small>Sugerido: ${item.isocyanateSuggestedKg == null ? '—' : `${Number(item.isocyanateSuggestedKg).toLocaleString('es-AR', { maximumFractionDigits: 3 })} kg`}</small></td><td>${item.materials.map(material => `${escape(material.name)}: ${Number(material.weightKg).toLocaleString('es-AR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} kg`).join('<br>')}</td></tr>`).join('') : '<tr><td colspan="7">No hay formulaciones que coincidan con los filtros.</td></tr>';
    historyStatus.textContent = `${history.length} formulación${history.length === 1 ? '' : 'es'} finalizada${history.length === 1 ? '' : 's'}.`;
  } catch (error) { historyRows.innerHTML = `<tr><td colspan="7">${escape(error.message)}</td></tr>`; historyStatus.textContent = ''; }
}

async function loadFormulaFilters() {
  try {
    const response = await fetch('/api/formulas', { cache: 'no-store' });
    const formulas = await response.json();
    formulaSelect.replaceChildren(new Option('Todas', ''), ...formulas.map(formula => new Option(`${formula.name} (${formula.code})`, formula.code)));
  } catch { /* El historial igual puede consultarse sin filtro de fórmula. */ }
}

async function loadRecord(file) {
  if (!file) { content.textContent = 'Seleccioná un mes para descargar sus registros.'; download.removeAttribute('href'); return; }
  download.href = `/api/records/${encodeURIComponent(file)}?download=1`;
  content.textContent = `TXT ${file} listo para descargar.`;
  try {
    const response = await fetch(`/api/records/${encodeURIComponent(file)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(await response.text() || 'No se pudo cargar el registro.');
  } catch (error) {
    content.textContent = '';
    download.removeAttribute('href');
    status.textContent = error.message;
  }
}

monthSelect.addEventListener('change', () => loadRecord(monthSelect.value));
formulaSelect.addEventListener('change', loadHistory);
fromInput.addEventListener('change', loadHistory);
toInput.addEventListener('change', loadHistory);
loadFormulaFilters().then(loadHistory);
try {
  const response = await fetch('/api/records', { cache: 'no-store' });
  const files = await response.json();
  monthSelect.replaceChildren();
  if (!files.length) {
    monthSelect.add(new Option('Todavía no hay registros finalizados', ''));
    status.textContent = 'El primer archivo aparece al finalizar una formulación completa.';
  } else {
    for (const file of files) monthSelect.add(new Option(file.replace('.txt', ''), file));
    await loadRecord(files[0]);
  }
} catch {
  monthSelect.replaceChildren(new Option('No se pudo cargar la lista', ''));
  status.textContent = 'Revisá que el servidor esté funcionando.';
}
