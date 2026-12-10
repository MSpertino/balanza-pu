const monthSelect = document.querySelector('#record-month');
const status = document.querySelector('#records-status');
const content = document.querySelector('#record-content');
const download = document.querySelector('#record-download');
const csvDownload = document.querySelector('#record-csv-download');
const formulaInput = document.querySelector('#history-formula');
const fromInput = document.querySelector('#history-from');
const toInput = document.querySelector('#history-to');
const historyStatus = document.querySelector('#history-status');
const historyRows = document.querySelector('#history-rows');

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const date = value => value ? new Date(value).toLocaleString('es-AR') : '—';
const kg = value => value == null || !Number.isFinite(Number(value)) ? '—' : `${Number(value).toLocaleString('es-AR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} kg`;

function renderDetail(item) {
  const iso = [
    ['Sugerido', item.isocyanateSuggestedKg],
    ['Cargado', item.isocyanateKg],
    ['Diferencia', item.isocyanateDifferenceKg]
  ].filter(([, value]) => value != null).map(([label, value]) => `<span><strong>${label}:</strong> ${kg(value)}</span>`).join('');
  const materials = item.materials.map(material => `<li><strong>${escape(material.name)}</strong> · rango ${kg(material.minKg)} a ${kg(material.maxKg)} · real ${kg(material.weightKg)} · tara ${kg(material.tareKg)} · <strong>${escape(material.result)}</strong></li>`).join('');
  return `<details><summary>Ver detalle</summary><div class="history-detail"><div><strong>Isocianato</strong><div class="history-detail-grid">${iso || '<span>Sin datos registrados</span>'}</div></div><div><strong>Materiales</strong><ul>${materials || '<li>Sin materiales registrados</li>'}</ul></div></div></details>`;
}

async function loadHistory() {
  const params = new URLSearchParams();
  if (formulaInput.value.trim()) params.set('formula', formulaInput.value.trim());
  if (fromInput.value) params.set('from', fromInput.value);
  if (toInput.value) params.set('to', toInput.value);
  historyStatus.textContent = 'Cargando historial…';
  try {
    const response = await fetch(`/api/history?${params}`, { cache: 'no-store' });
    const history = await response.json();
    if (!response.ok) throw new Error(history.error || 'No se pudo cargar el historial.');
    historyRows.innerHTML = history.length ? history.map(item => `<tr><td><strong>${escape(item.id)}</strong></td><td>${escape(date(item.finishedAt))}</td><td><strong>${escape(item.formulaName)}</strong><small>${escape(item.formulaCode)}</small></td><td>${escape(item.operator)}</td><td>${kg(item.polyolKg)}</td><td>${kg(item.isocyanateKg)}<small>Sugerido: ${kg(item.isocyanateSuggestedKg)}</small></td><td>${renderDetail(item)}</td></tr>`).join('') : '<tr><td colspan="7">No hay formulaciones que coincidan con los filtros.</td></tr>';
    historyStatus.textContent = `${history.length} formulación${history.length === 1 ? '' : 'es'} finalizada${history.length === 1 ? '' : 's'}.`;
  } catch (error) {
    historyRows.innerHTML = `<tr><td colspan="7">${escape(error.message)}</td></tr>`;
    historyStatus.textContent = '';
  }
}

async function loadRecord(file) {
  if (!file) {
    content.textContent = 'Seleccioná un mes para descargar sus registros.';
    download.removeAttribute('href');
    csvDownload.removeAttribute('href');
    return;
  }
  const encodedFile = encodeURIComponent(file);
  const csvFile = file.replace(/\.txt$/, '.csv');
  download.href = `/api/records/${encodedFile}?download=1`;
  csvDownload.href = `/api/records/${encodeURIComponent(csvFile)}?download=1`;
  content.textContent = `TXT y CSV de ${file.replace('.txt', '')} listos para descargar.`;
  try {
    const response = await fetch(`/api/records/${encodedFile}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(await response.text() || 'No se pudo cargar el registro.');
  } catch (error) {
    content.textContent = '';
    download.removeAttribute('href');
    csvDownload.removeAttribute('href');
    status.textContent = error.message;
  }
}

monthSelect.addEventListener('change', () => loadRecord(monthSelect.value));
formulaInput.addEventListener('input', loadHistory);
fromInput.addEventListener('change', loadHistory);
toInput.addEventListener('change', loadHistory);
loadHistory();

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
