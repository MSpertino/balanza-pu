const $ = selector => document.querySelector(selector);
let editingCode = null, editingVersion = null;
let formulas = [];
let formulaPage = 1;
const formulaPageSize = 5;
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const formulaSearchLabel = document.querySelector('.formula-search');
const formulaLibraryHead = document.querySelector('.formula-library-head');
if (formulaSearchLabel && formulaLibraryHead) formulaLibraryHead.append(formulaSearchLabel);
const formulaStatusLabel = document.querySelector('.formula-status-filter');
if (formulaStatusLabel && formulaLibraryHead) formulaLibraryHead.append(formulaStatusLabel);
async function request(url, options = {}) {
  const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'No se pudo completar la operación.');
  return data;
}
function addMaterial(item = {}) {
  const row = document.createElement('div');
  row.className = 'material-row';
  row.innerHTML = `<label>Código<input data-field="material" required value="${escape(item.material || '')}" placeholder="MAT-ADITIVO"></label><label>Nombre<input data-field="name" required value="${escape(item.name || '')}" placeholder="Aditivo A"></label><label>Cantidad ref. (kg)<input data-field="referenceKg" type="number" min="0.000001" step="any" required value="${item.referenceKg ?? ''}"></label><label>Tolerancia (%)<input data-field="tolerancePct" type="number" min="0" max="100" step="0.1" required value="${item.tolerancePct ?? 2}"></label><label>Instrucción previa (opcional)<input data-field="instruction" value="${escape(item.instruction || '')}" placeholder="Agregar agua"></label><button type="button" class="remove-material secondary" title="Quitar material">Quitar</button>`;
  row.insertAdjacentHTML('beforeend', `<label>Modo de tolerancia<select data-field="toleranceMode"><option value="PERCENT">Porcentual</option><option value="ABSOLUTE">Absoluta (kg)</option></select></label><label>Tolerancia absoluta (kg)<input data-field="toleranceKg" type="number" min="0" step="any" value="${item.toleranceKg ?? 0}"></label><label>DirecciÃ³n<select data-field="toleranceDirection"><option value="BOTH">Ambos lados</option><option value="UP_ONLY">Solo hacia arriba</option></select></label>`);
  row.querySelector('[data-field="toleranceMode"]').value = item.toleranceMode || 'PERCENT';
  row.querySelector('[data-field="tolerancePct"]').closest('label').remove();
  row.append(row.querySelector('.remove-material'));
  row.querySelector('[data-field="toleranceDirection"]').value = item.toleranceDirection || 'BOTH';
  const mode = row.querySelector('[data-field="toleranceMode"]');
  const toleranceInput = row.querySelector('[data-field="toleranceKg"]');
  const toleranceLabel = toleranceInput.closest('label');
  const setToleranceMode = () => {
    const absolute = mode.value === 'ABSOLUTE';
    toleranceLabel.firstChild.textContent = absolute ? 'Tolerancia absoluta (kg)' : 'Tolerancia (%)';
    toleranceInput.dataset.field = absolute ? 'toleranceKg' : 'tolerancePct';
    toleranceInput.min = '0';
    toleranceInput.max = absolute ? '' : '100';
    toleranceInput.step = absolute ? 'any' : '0.1';
    toleranceInput.value = absolute ? (item.toleranceKg ?? 0) : (item.tolerancePct ?? 2);
  };
  mode.addEventListener('change', setToleranceMode);
  setToleranceMode();
  row.querySelector('[data-field="toleranceDirection"]').closest('label').firstChild.textContent = 'Direcci\u00f3n';
  row.querySelector('.remove-material').onclick = () => { if ($('#materials').children.length > 1) row.remove(); };
  $('#materials').append(row);
}
function readMaterials() {
  return [...document.querySelectorAll('.material-row')].map(row => Object.fromEntries([...row.querySelectorAll('[data-field]')].map(input => [input.dataset.field, ['referenceKg', 'tolerancePct', 'toleranceKg'].includes(input.dataset.field) ? Number(input.value) : input.value.trim()])));
}
function renderFormulaDetail(formula) {
  const detail = $('#formula-detail');
  if (!formula) { detail.innerHTML = '<p class="muted">No hay fórmulas guardadas.</p>'; return; }
  detail.innerHTML = `<div class="formula-detail-head"><div><strong>${escape(formula.code)} · ${escape(formula.name)}</strong><p class="muted">Poliol de referencia: ${formula.referencePolyolKg} kg · Isocianato de referencia: ${formula.referenceIsocyanateKg ?? 'sin configurar'} kg · ${formula.formula.length} material${formula.formula.length === 1 ? '' : 'es'}</p></div><div class="formula-actions"><button type="button" class="secondary edit-formula">Editar</button><button type="button" class="secondary delete-formula">Eliminar</button></div></div><div>${formula.formula.map((item, index) => `<span class="formula-tag">${index + 1}. ${escape(item.name)} · ${item.referenceKg} kg · ±${item.tolerancePct}%</span>`).join('')}</div>`;
  detail.querySelector('.edit-formula').onclick = () => editFormula(formula);
  detail.querySelector('.delete-formula').onclick = () => deleteFormula(formula.code);
}
function renderFormulaCards() {
  const detail = $('#formula-detail');
  const query = ($('#formula-search')?.value || '').trim().toUpperCase();
  const status = $('#formula-status-filter')?.value || 'ACTIVE';
  const visible = formulas.filter(formula => (status === 'ALL' || (status === 'ACTIVE' ? formula.active !== false : formula.active === false)) && [formula.code, formula.name, ...(formula.formula || []).flatMap(item => [item.material, item.name])].join(' ').toUpperCase().includes(query));
  const totalPages = Math.max(1, Math.ceil(visible.length / formulaPageSize));
  formulaPage = Math.min(formulaPage, totalPages);
  const pageItems = visible.slice((formulaPage - 1) * formulaPageSize, formulaPage * formulaPageSize);
  visible.splice(0, visible.length, ...pageItems);
  if (!visible.length) { detail.innerHTML = '<p class="muted">No se encontraron fórmulas.</p>'; return; }
  detail.innerHTML = visible.map(formula => `<article class="formula-item"><div class="formula-detail-head"><div><strong>${escape(formula.code)} · ${escape(formula.name)}</strong><p class="muted">Poliol de referencia: ${formula.referencePolyolKg} kg · Isocianato de referencia: ${formula.referenceIsocyanateKg ?? 'sin configurar'} kg · ${formula.formula.length} material${formula.formula.length === 1 ? '' : 'es'}</p></div><div class="formula-actions"><button type="button" class="secondary edit-formula" data-code="${escape(formula.code)}">Editar</button><button type="button" class="secondary delete-formula" data-code="${escape(formula.code)}">Eliminar</button></div></div><div>${formula.formula.map((item, index) => `<span class="formula-tag">${index + 1}. ${escape(item.name)} · ${item.referenceKg} kg</span>`).join('')}</div></article>`).join('');
  $('#formula-page').textContent = `PÃ¡gina ${formulaPage} de ${totalPages}`;
  $('#formula-previous').disabled = formulaPage <= 1;
  $('#formula-next').disabled = formulaPage >= totalPages;
  detail.querySelectorAll('.formula-item').forEach((card, index) => card.querySelectorAll('button[data-code]').forEach(button => button.dataset.version = String(pageItems[index].version ?? 1)));
  detail.querySelectorAll('.edit-formula').forEach(button => button.onclick = () => editFormula(formulas.find(formula => formula.code === button.dataset.code && (formula.version ?? 1) === Number(button.dataset.version))));
  detail.querySelectorAll('.delete-formula').forEach(button => {
    const formula = formulas.find(item => item.code === button.dataset.code && (item.version ?? 1) === Number(button.dataset.version));
    const title = button.closest('.formula-detail-head').querySelector('strong');
    title.textContent = `${formula.code} · ${formula.name} · versión ${formula.version ?? 1} · ${formula.active === false ? 'INACTIVA' : 'ACTIVA'}`;
    button.textContent = formula.active === false ? 'Activar' : 'Desactivar';
    button.onclick = () => setFormulaActive(formula);
  });
}
function renderFormulaList(nextFormulas) {
  formulas = nextFormulas;
  renderFormulaCards();
  return;
  const select = $('#formula-select');
  const previous = select.value;
  select.innerHTML = formulas.map(formula => `<option value="${escape(formula.code)}">${escape(formula.code)} · ${escape(formula.name)}</option>`).join('') || '<option value="">No hay fórmulas</option>';
  if (formulas.some(formula => formula.code === previous)) select.value = previous;
  renderFormulaDetail(formulas.find(formula => formula.code === select.value) || formulas[0]);
}
async function load() { renderFormulaList(await request('/api/formulas')); }
$('#formula-search').oninput = () => { formulaPage = 1; renderFormulaCards(); };
$('#formula-status-filter').onchange = () => { formulaPage = 1; renderFormulaCards(); };
$('#formula-previous').onclick = () => { formulaPage -= 1; renderFormulaCards(); };
$('#formula-next').onclick = () => { formulaPage += 1; renderFormulaCards(); };
$('#formula-select').onchange = event => renderFormulaDetail(formulas.find(formula => formula.code === event.target.value));
$('#add-material').onclick = () => addMaterial();
function askDelete(code) {
  const modal = $('#formula-modal');
  $('#modal-message').textContent = `¿Eliminar la fórmula ${code}?`;
  modal.hidden = false;
  return new Promise(resolve => {
    const close = result => { modal.hidden = true; $('#modal-cancel').onclick = null; $('#modal-confirm').onclick = null; resolve(result); };
    $('#modal-cancel').onclick = () => close(false);
    $('#modal-confirm').onclick = () => close(true);
  });
}
function editFormula(formula) {
  editingCode = formula.code; editingVersion = formula.version ?? 1; $('#code').value = formula.code; $('#code').disabled = true; $('#name').value = formula.name; $('#reference-polyol').value = formula.referencePolyolKg; $('#reference-isocyanate').value = formula.referenceIsocyanateKg ?? ''; $('#materials').replaceChildren(); formula.formula.forEach(addMaterial); $('#cancel-edit').classList.remove('hidden'); window.scrollTo({ top: 0, behavior: 'smooth' });
}
async function setFormulaActive(formula) {
  try { await request(`/api/formulas/${encodeURIComponent(formula.code)}/${formula.version ?? 1}/status`, { method: 'POST', body: JSON.stringify({ active: formula.active === false }) }); await load(); }
  catch (error) { $('#formula-error').textContent = error.message; }
}
async function deleteFormula(code) {
  if (!await askDelete(code)) return;
  try { await request(`/api/formulas/${encodeURIComponent(code)}`, { method: 'DELETE' }); await load(); }
  catch (error) { $('#formula-error').textContent = error.message; }
}
function resetForm() { editingCode = null; editingVersion = null; $('#formula-form').reset(); $('#code').disabled = false; $('#reference-polyol').value = 190; $('#reference-isocyanate').value = ''; $('#materials').replaceChildren(); addMaterial(); $('#cancel-edit').classList.add('hidden'); }
$('#cancel-edit').onclick = resetForm;
$('#formula-form').onsubmit = async event => {
  event.preventDefault(); $('#formula-error').textContent = '';
  try { await request('/api/formulas', { method: 'POST', body: JSON.stringify({ code: $('#code').value, name: $('#name').value, editingVersion, referencePolyolKg: Number($('#reference-polyol').value), referenceIsocyanateKg: Number($('#reference-isocyanate').value), formula: readMaterials() }) }); resetForm(); await load(); }
  catch (error) { $('#formula-error').textContent = error.message; }
};
addMaterial(); load().catch(error => { $('#formula-error').textContent = error.message; });
