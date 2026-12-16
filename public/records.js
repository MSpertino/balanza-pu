const monthSelect = document.querySelector('#record-month');
const status = document.querySelector('#records-status');
const content = document.querySelector('#record-content');
const download = document.querySelector('#record-download');
const excelDownload = document.querySelector('#record-excel-download');
const eventDay = document.querySelector('#event-day');
const eventDownload = document.querySelector('#event-download');
const formulaInput = document.querySelector('#history-formula');
const fromInput = document.querySelector('#history-from');
const toInput = document.querySelector('#history-to');
const historyStatus = document.querySelector('#history-status');
const historyRows = document.querySelector('#history-rows');
const previousPage = document.querySelector('#history-previous');
const nextPage = document.querySelector('#history-next');
const pageStatus = document.querySelector('#history-page');
const pageSize = 10;
let currentPage = 1;
let filteredHistory = [];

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

function updateEventDownload() {
  if (!eventDay.value) {
    eventDownload.removeAttribute('href');
    return;
  }
  eventDownload.href = `/api/events/${eventDay.value.replaceAll('-', '')}.txt?download=1`;
}

function renderHistoryPage() {
  const totalPages = Math.max(1, Math.ceil(filteredHistory.length / pageSize));
  currentPage = Math.min(currentPage, totalPages);
  const start = (currentPage - 1) * pageSize;
  const pageItems = filteredHistory.slice(start, start + pageSize);
  historyRows.innerHTML = pageItems.length ? pageItems.map(item => `<tr><td><strong>${escape(item.id)}</strong></td><td>${escape(date(item.finishedAt))}</td><td><strong>${escape(item.formulaName)}</strong><small>${escape(item.formulaCode)} · Versión ${item.formulaVersion ?? 1}</small></td><td>${escape(item.operator)}</td><td>${kg(item.polyolKg)}</td><td>${kg(item.isocyanateKg)}<small>Sugerido: ${kg(item.isocyanateSuggestedKg)}</small></td><td>${renderDetail(item)}</td></tr>`).join('') : '<tr><td colspan="7">No hay formulaciones que coincidan con los filtros.</td></tr>';
  pageStatus.textContent = `Página ${currentPage} de ${totalPages}`;
  previousPage.disabled = currentPage <= 1;
  nextPage.disabled = currentPage >= totalPages;
}

async function loadHistory(resetPage = false) {
  if (resetPage) currentPage = 1;
  const params = new URLSearchParams();
  if (formulaInput.value.trim()) params.set('formula', formulaInput.value.trim());
  if (fromInput.value) params.set('from', fromInput.value);
  if (toInput.value) params.set('to', toInput.value);
  historyStatus.textContent = 'Cargando historial…';
  try {
    const response = await fetch(`/api/history?${params}`, { cache: 'no-store' });
    const history = await response.json();
    if (!response.ok) throw new Error(history.error || 'No se pudo cargar el historial.');
    filteredHistory = history;
    renderHistoryPage();
    historyStatus.textContent = `${history.length} formulación${history.length === 1 ? '' : 'es'} finalizada${history.length === 1 ? '' : 's'}.`;
  } catch (error) {
    filteredHistory = [];
    historyRows.innerHTML = `<tr><td colspan="7">${escape(error.message)}</td></tr>`;
    historyStatus.textContent = '';
    pageStatus.textContent = 'Página 1 de 1';
    previousPage.disabled = true;
    nextPage.disabled = true;
  }
}

async function loadRecord(file) {
  if (!file) {
    content.textContent = 'Seleccioná un mes para descargar sus registros.';
    download.removeAttribute('href');
    excelDownload.removeAttribute('href');
    return;
  }
  const encodedFile = encodeURIComponent(file);
  download.href = `/api/records/${encodedFile}?download=1`;
  excelDownload.href = `/api/records/${encodeURIComponent(file.replace(/\.txt$/, '.xls'))}?download=1`;
  content.textContent = `TXT y CSV de ${file.replace('.txt', '')} listos para descargar.`;
  try {
    const response = await fetch(`/api/records/${encodedFile}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(await response.text() || 'No se pudo cargar el registro.');
  } catch (error) {
    content.textContent = '';
    download.removeAttribute('href');
    excelDownload.removeAttribute('href');
    status.textContent = error.message;
  }
}

monthSelect.addEventListener('change', () => loadRecord(monthSelect.value));
formulaInput.addEventListener('input', () => loadHistory(true));
fromInput.addEventListener('change', () => loadHistory(true));
toInput.addEventListener('change', () => loadHistory(true));
eventDay.addEventListener('change', updateEventDownload);
previousPage.addEventListener('click', () => { if (currentPage > 1) { currentPage -= 1; renderHistoryPage(); } });
nextPage.addEventListener('click', () => { if (currentPage < Math.ceil(filteredHistory.length / pageSize)) { currentPage += 1; renderHistoryPage(); } });
loadHistory();

eventDay.value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
updateEventDownload();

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
