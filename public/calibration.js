const grams = document.querySelector('#grams');
const status = document.querySelector('#calibration-status');
const buttons = document.querySelectorAll('button');
async function run(url, payload) {
  buttons.forEach(button => { button.disabled = true; });
  status.className = 'calibration-status';
  status.textContent = 'Esperando confirmación de la balanza…';
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudo completar la operación.');
    status.className = 'calibration-status success';
    status.textContent = data.message;
  } catch (error) {
    status.className = 'calibration-status error';
    status.textContent = error.message;
  } finally { buttons.forEach(button => { button.disabled = false; }); }
}
document.querySelector('#tare').onclick = () => run('/api/calibration/tare', {});
document.querySelector('#calibrate').onclick = () => run('/api/calibration/calibrate', { grams: Number(grams.value) });
