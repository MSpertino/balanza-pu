const monthSelect = document.querySelector('#record-month');
const status = document.querySelector('#records-status');
const content = document.querySelector('#record-content');

async function loadRecord(file) {
  if (!file) { content.textContent = 'Seleccioná un mes para ver sus registros.'; return; }
  content.textContent = 'Cargando…';
  try {
    const response = await fetch(`/api/records/${encodeURIComponent(file)}`, { cache: 'no-store' });
    const data = await response.text();
    if (!response.ok) throw new Error(data || 'No se pudo cargar el registro.');
    content.textContent = data;
  } catch (error) {
    content.textContent = '';
    status.textContent = error.message;
  }
}

monthSelect.addEventListener('change', () => loadRecord(monthSelect.value));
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
