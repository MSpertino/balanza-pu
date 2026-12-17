const $ = selector => document.querySelector(selector);
let session = null, busy = false, liveWeightKg = null, formulaOptions = [];
let devicePoll, deviceRequestInFlight = false;
const kg = value => value == null ? '—' : Number(value).toLocaleString('es-AR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const toleranceLabel = step => step?.toleranceMode === 'ABSOLUTE' ? `±${kg(step.toleranceKg)} kg` : `±${Number(step?.tolerancePct ?? 0).toLocaleString('es-AR', { maximumFractionDigits: 1 })}%`;
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
function updateWeightProgress(s) {
  const fill = $('#progress-fill');
  if (!fill) return;
  if (!s.currentStep || s.minKg == null || s.maxKg == null) {
    fill.style.width = '0%';
    fill.className = 'progress-fill';
    $('#progress-safe-range').style.left = '0%';
    $('#progress-safe-range').style.width = '0%';
    $('#progress-min-marker').style.left = '0%';
    $('#progress-max-marker').style.left = '0%';
    $('#progress-value').textContent = '';
    $('#progress-min').textContent = '';
    $('#progress-max').textContent = '';
    return;
  }
  const weight = Math.max(0, Number(s.currentWeightKg) || 0);
  const max = Number(s.maxKg);
  // Dejamos un pequeño margen después del máximo para que el exceso se vea.
  const scaleMax = max > 0 ? max * 1.1 : 1;
  // Si la tolerancia absoluta produce un mínimo negativo, el límite visual queda
  // en el inicio de la pista, porque la balanza no muestra pesos negativos.
  const minPercent = Math.max(0, Math.min(100, (Number(s.minKg) / scaleMax) * 100));
  const maxPercent = Math.max(minPercent, Math.min(100, (max / scaleMax) * 100));
  fill.style.left = '0%';
  fill.style.width = `${Math.min(100, (weight / scaleMax) * 100)}%`;
  // La barra comunica la posición respecto del rango. La estabilidad sigue
  // siendo requisito para registrar, pero no cambia su color visual.
  const visualSignal = s.needsTare || s.negativeReading
    ? 'amarillo'
    : weight > max
      ? 'rojo'
      : weight < Number(s.minKg) || weight <= 0
        ? 'amarillo'
        : 'verde';
  fill.className = `progress-fill ${visualSignal}`;
  $('#progress-safe-range').style.left = `${minPercent}%`;
  $('#progress-safe-range').style.width = `${Math.max(0, maxPercent - minPercent)}%`;
  $('#progress-min-marker').style.left = `${minPercent}%`;
  $('#progress-max-marker').style.left = `${maxPercent}%`;
  $('#progress-value').textContent = s.negativeReading ? `Lectura negativa: ${kg(s.rawNetWeightKg)} kg` : `${kg(weight)} kg`;
  $('#progress-min').textContent = `Mínimo: ${kg(s.minKg)} kg`;
  $('#progress-max').textContent = `Máximo: ${kg(s.maxKg)} kg`;
}
async function request(url, options = {}) {
  let response;
  try { response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options }); }
  catch { throw new Error('Sin conexión con el servidor. No se registraron cambios. Volvé a conectar y actualizá.'); }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'No se pudo completar la operación.');
  return data;
}
function render() {
  $('#start-card').classList.toggle('hidden', !!session);
  $('#work-card').classList.toggle('hidden', !session);
  if (!session) return;
  const s = session;
  const selectingMaterial = !s.currentStep && s.selectedStepIndex == null;
  $('#material-selector').classList.toggle('hidden', !selectingMaterial);
  $('.work-layout').classList.toggle('hidden', selectingMaterial);
  $('#finish').classList.toggle('hidden', !selectingMaterial);
  $('#new').classList.toggle('hidden', !selectingMaterial);
  $('#back-materials').classList.toggle('hidden', selectingMaterial);
  $('#weight').textContent = kg(s.currentWeightKg);
  $('#product-name').textContent = s.productName;
  $('#session-id').textContent = `${s.id} · ${s.operator}`;
  $('#status').textContent = s.status;
  $('#step').textContent = s.currentStep ? s.currentStep.name : 'Pesaje completo';
  $('#material-note').disabled = !s.currentStep || busy;
  if (!s.currentStep) $('#material-note').value = '';
  $('#target').textContent = s.currentStep?.targetKg != null ? `Objetivo: ${kg(s.currentStep.targetKg)} kg · ${toleranceLabel(s.currentStep)}${s.currentStep.toleranceDirection === 'UP_ONLY' ? ' · solo hacia arriba' : ''} · Rango: ${kg(s.minKg)} a ${kg(s.maxKg)} kg` : 'El peso real del poliol define los objetivos de los aditivos.';
  const instructionCard = $('#instruction-modal');
  instructionCard.classList.toggle('hidden', !s.currentStep?.instruction || s.instructionConfirmed);
  $('#instruction-text').textContent = s.currentStep?.instruction || '';
  $('#confirm-instruction').disabled = busy || s.instructionConfirmed;
  $('#signal').className = `signal ${s.signal.toLowerCase()}`;
  $('#signal').textContent = `${s.signal} · ${s.message}`;
  updateWeightProgress(s);
  $('#record').disabled = busy || !s.canRecord || !s.instructionConfirmed;
  $('#finish').disabled = busy || !s.canFinish;
  $('#zero').disabled = busy || !s.canZero || !s.instructionConfirmed;
  const completed = new Set(s.entries.filter(e => !e.voidedAt).map(e => e.stepIndex));
  $('#progress-count').textContent = `${completed.size} de ${s.steps.length} registrados`;
  $('#recipe').innerHTML = s.steps.map((step, index) => {
    const isCurrent = s.currentStep?.stepIndex === step.stepIndex;
    const isDone = completed.has(step.stepIndex);
    const state = isCurrent ? '<span class="recipe-state">AHORA · COLOCÁ ESTE MATERIAL</span>' : isDone ? '<span class="recipe-state">LISTO</span>' : '';
    return `<button type="button" class="recipe-row recipe-choice ${isCurrent ? 'current' : ''} ${isDone ? 'done' : ''}" data-step-index="${step.stepIndex}" ${isDone || busy ? 'disabled' : ''}><span class="recipe-number">${index + 1}</span><span class="recipe-name">${escape(step.name)}</span><span class="recipe-target">${step.targetKg == null ? 'Peso libre' : `${kg(step.targetKg)} kg<br>${toleranceLabel(step)}`}</span>${state}</button>`;
  }).join('');
  document.querySelectorAll('.recipe-choice:not(:disabled)').forEach(button => {
    button.onclick = () => run(() => act('select-material', { stepIndex: Number(button.dataset.stepIndex) }));
  });
  $('#material-selector-list').innerHTML = selectingMaterial
    ? s.steps.map((step, index) => {
      const done = completed.has(step.stepIndex);
      return `<button type="button" class="material-selector-choice" data-step-index="${step.stepIndex}" ${done ? 'disabled' : ''}><span class="material-selector-number">${index + 1}</span><span><strong>${escape(step.name)}</strong><small>${step.targetKg == null ? 'Peso libre' : `${kg(step.targetKg)} kg · ${toleranceLabel(step)}`}</small></span><span class="material-selector-action">${done ? 'LISTO' : 'PESAR'}</span></button>`;
    }).join('')
    : '';
  document.querySelectorAll('.material-selector-choice:not(:disabled)').forEach(button => {
    button.onclick = () => run(() => act('select-material', { stepIndex: Number(button.dataset.stepIndex) }));
  });
  $('#entries').innerHTML = s.entries.length ? s.entries.map(e => `<div class="entry ${e.voidedAt ? 'voided' : ''}"><span>${escape(e.name)}${e.voidedAt ? ' · ANULADO' : ''}</span><strong>${kg(e.weightKg)} kg</strong></div>`).join('') : '<p class="muted">Todavía no hay pesadas registradas.</p>';
}
async function loadDevices() {
  if (deviceRequestInFlight) return;
  deviceRequestInFlight = true;
  try {
    const devices = await request('/api/devices');
    const device = devices.find(item => item.deviceId === 'balanza-usb-local') || devices.find(item => item.status === 'ONLINE' && item.latest?.source === 'USB') || devices.find(item => item.status === 'ONLINE') || devices[0];
    const status = $('#device-status');
    status.className = `device-status ${device?.status === 'ONLINE' ? 'online' : 'offline'}`;
    const source = device?.deviceId === 'balanza-usb-local' || device?.latest?.source === 'USB' ? 'USB local' : 'Wi‑Fi';
    const raw = device?.latest?.raw != null ? ` · raw ${device.latest.raw}` : '';
    status.textContent = device ? `Balanza ${source}: ${device.status}${device.latest?.weightKg != null ? ` · ${kg(device.latest.weightKg)} kg` : raw}` : 'Balanza: no registrada';
    const live = $('#hardware-live');
    if (live) {
      live.textContent = device?.latest?.raw != null
        ? `Lectura HX711 por ${source}: raw ${device.latest.raw} · ${device.latest.tared ? 'tara aplicada' : 'sin tara'} · ${device.latest.calibrated ? 'calibrada' : 'sin calibrar'}`
        : 'Lectura HX711: esperando datos…';
    }
    // Reflejar la lectura física en tiempo real sin modificar todavía la pesada
    // de la formulación. El botón "Leer balanza" sigue siendo el que la toma.
    liveWeightKg = device?.latest?.weightKg != null ? Number(device.latest.weightKg) : null;
    if (!busy && session && device?.deviceId === 'balanza-usb-local' && liveWeightKg != null) {
      try {
        const liveSession = await request(`/api/sessions/${session.id}/live`);
        session = liveSession;
        $('#weight').textContent = kg(session.currentWeightKg);
        $('#signal').className = `signal ${session.signal.toLowerCase()}`;
        $('#signal').textContent = `${session.signal} · ${session.message}`;
        updateWeightProgress(session);
        $('#record').disabled = busy || !session.canRecord || !session.instructionConfirmed;
        $('#zero').disabled = busy || !session.canZero || !session.instructionConfirmed;
        $('#hardware-live').textContent = `Lectura HX711 por USB local: raw ${device.latest.raw} · ${device.latest.stable ? 'estable' : 'inestable'} · ${device.latest.tared ? 'tara aplicada' : 'sin tara'} · ${device.latest.calibrated ? 'calibrada' : 'sin calibrar'}`;
      } catch { /* El último estado queda visible hasta recibir una lectura nueva. */ }
    }
  } catch { $('#device-status').textContent = 'Balanza Wi‑Fi: servidor no disponible'; }
  finally { deviceRequestInFlight = false; }
}
async function run(task, errorId = '#work-error') {
  if (busy) return;
  busy = true; $(errorId).textContent = ''; render();
  try { await task(); }
  catch (error) { $(errorId).textContent = error.message; }
  finally { busy = false; render(); }
}
async function act(action, payload = {}) {
  session = await request(`/api/sessions/${session.id}/${action}`, { method: 'POST', body: JSON.stringify(payload) });
}
document.querySelectorAll('[data-polyol]').forEach(button => button.onclick = () => { $('#polyol').value = button.dataset.polyol; });
$('#start').onclick = () => run(async () => {
  const selectedOperator = $('#operator').value.trim();
  if (!selectedOperator) throw new Error('Seleccioná o ingresá el operador antes de comenzar.');
  session = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ productCode: $('#product').value.trim().toUpperCase(), operator: selectedOperator, polyolKg: Number($('#polyol').value) }) });
  localStorage.setItem('balanza-session', session.id);
}, '#start-error');
$('#zero').onclick = () => run(async () => {
  await act('zero');
});
$('#confirm-instruction').onclick = () => run(async () => {
  await act('confirm-instruction');
});
$('#record').onclick = () => run(async () => {
  const note = $('#material-note').value;
  if (liveWeightKg != null) await act('live-weight');
  await act('record', { expectedMaterial: session.currentStep?.material, note });
  $('#material-note').value = '';
});
$('#finish').onclick = () => run(() => act('finish'));
$('#new').onclick = () => { if (busy) return; session = null; localStorage.removeItem('balanza-session'); render(); };
$('#back-materials').onclick = () => run(() => act('clear-selection'));
async function resume(id) {
  session = await request(`/api/sessions/${encodeURIComponent(id)}`);
  localStorage.setItem('balanza-session', session.id);
}
run(async () => {
  formulaOptions = await request('/api/products');
  $('#products').replaceChildren(...formulaOptions.map(p => {
    const button = document.createElement('button'); button.className = 'formula-choice';
    const components = (p.formula || p.materials || p.steps || []).map(item => item.name || item.material).filter(Boolean).join(' · ');
    button.innerHTML = `<strong>${escape(p.name || 'Fórmula')}</strong><small>versión ${p.version ?? 1}${components ? ` · ${escape(components)}` : ''}</small>`;
    button.onclick = () => {
      $('#product').value = p.code;
      document.querySelectorAll('.formula-choice').forEach(choice => choice.classList.remove('selected'));
      button.classList.add('selected');
    }; return button;
  }));
  const saved = localStorage.getItem('balanza-session');
  if (saved) await resume(saved);
}, '#start-error');
loadDevices();
// El firmware publica una muestra cada ~100 ms; refrescamos la pantalla cada 100 ms.
devicePoll = setInterval(loadDevices, 100);
