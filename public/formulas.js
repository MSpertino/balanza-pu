const $ = selector => document.querySelector(selector);
let editingCode = null;
let formulas = [];
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
async function request(url, options = {}) {
  const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'No se pudo completar la operación.');
  return data;
}
function addMaterial(item = {}) {
  const row = document.createElement('div');
  row.className = 'material-row';
  row.innerHTML = `<label>Código<input data-field="material" required value="${escape(item.material || '')}" placeholder="MAT-ADITIVO"></label><label>Nombre<input data-field="name" required value="${escape(item.name || '')}" placeholder="Aditivo A"></label><label>Cantidad ref. (kg)<input data-field="referenceKg" type="number" min="0.000001" step="any" required value="${item.referenceKg ?? ''}"></label><label>Tolerancia (%)<input data-field="tolerancePct" type="number" min="0" max="100" step="0.1" required value="${item.tolerancePct ?? 2}"></label><button type="button" class="remove-material secondary" title="Quitar material">Quitar</button>`;
  row.querySelector('.remove-material').onclick = () => { if ($('#materials').children.length > 1) row.remove(); };
  $('#materials').append(row);
}
function readMaterials() {
  return [...document.querySelectorAll('.material-row')].map(row => Object.fromEntries([...row.querySelectorAll('[data-field]')].map(input => [input.dataset.field, ['referenceKg', 'tolerancePct'].includes(input.dataset.field) ? Number(input.value) : input.value.trim()])));
}
function renderFormulaDetail(formula) {
  const detail = $('#formula-detail');
  if (!formula) { detail.innerHTML = '<p class="muted">No hay fórmulas guardadas.</p>'; return; }
  detail.innerHTML = `<div class="formula-detail-head"><div><strong>${escape(formula.code)} · ${escape(formula.name)}</strong><p class="muted">Poliol de referencia: ${formula.referencePolyolKg} kg · Isocianato de referencia: ${formula.referenceIsocyanateKg ?? 'sin configurar'} kg · ${formula.formula.length} material${formula.formula.length === 1 ? '' : 'es'}</p></div><div class="formula-actions"><button type="button" class="secondary edit-formula">Editar</button><button type="button" class="secondary delete-formula">Eliminar</button></div></div><div>${formula.formula.map((item, index) => `<span class="formula-tag">${index + 1}. ${escape(item.name)} · ${item.referenceKg} kg · ±${item.tolerancePct}%</span>`).join('')}</div>`;
  detail.querySelector('.edit-formula').onclick = () => editFormula(formula);
  detail.querySelector('.delete-formula').onclick = () => deleteFormula(formula.code);
}
function renderFormulaList(nextFormulas) {
  formulas = nextFormulas;
  const select = $('#formula-select');
  const previous = select.value;
  select.innerHTML = formulas.map(formula => `<option value="${escape(formula.code)}">${escape(formula.code)} · ${escape(formula.name)}</option>`).join('') || '<option value="">No hay fórmulas</option>';
  if (formulas.some(formula => formula.code === previous)) select.value = previous;
  renderFormulaDetail(formulas.find(formula => formula.code === select.value) || formulas[0]);
}
async function load() { renderFormulaList(await request('/api/formulas')); }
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
  editingCode = formula.code; $('#code').value = formula.code; $('#code').disabled = true; $('#name').value = formula.name; $('#reference-polyol').value = formula.referencePolyolKg; $('#reference-isocyanate').value = formula.referenceIsocyanateKg ?? ''; $('#materials').replaceChildren(); formula.formula.forEach(addMaterial); $('#cancel-edit').classList.remove('hidden'); window.scrollTo({ top: 0, behavior: 'smooth' });
}
async function deleteFormula(code) {
  if (!await askDelete(code)) return;
  try { await request(`/api/formulas/${encodeURIComponent(code)}`, { method: 'DELETE' }); await load(); }
  catch (error) { $('#formula-error').textContent = error.message; }
}
function resetForm() { editingCode = null; $('#formula-form').reset(); $('#code').disabled = false; $('#reference-polyol').value = 190; $('#reference-isocyanate').value = ''; $('#materials').replaceChildren(); addMaterial(); $('#cancel-edit').classList.add('hidden'); }
$('#cancel-edit').onclick = resetForm;
$('#formula-form').onsubmit = async event => {
  event.preventDefault(); $('#formula-error').textContent = '';
  try { await request('/api/formulas', { method: 'POST', body: JSON.stringify({ code: $('#code').value, name: $('#name').value, referencePolyolKg: Number($('#reference-polyol').value), referenceIsocyanateKg: Number($('#reference-isocyanate').value), formula: readMaterials() }) }); resetForm(); await load(); }
  catch (error) { $('#formula-error').textContent = error.message; }
};
addMaterial(); load().catch(error => { $('#formula-error').textContent = error.message; });
