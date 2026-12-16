const grams = document.querySelector('#grams');
const status = document.querySelector('#calibration-status');
const buttons = document.querySelectorAll('button');
const ageStatus = document.querySelector('#calibration-age');
const formatInterval = minutes => {
  const value = Number(minutes);
  if (value >= 1440 && value % 1440 === 0) return `${value / 1440} días`;
  return `${value} minutos`;
};
const formatDate = value => value ? new Date(value).toLocaleString('es-AR') : 'sin registro';
async function loadCalibrationStatus() {
  try {
    const response = await fetch('/api/calibration/status', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudo consultar la calibración.');
    if (!data.last) {
      ageStatus.className = 'calibration-status error';
      ageStatus.textContent = `Todavía no hay una calibración registrada. Se recomienda calibrar cada ${formatInterval(data.intervalMinutes)}.`;
    } else if (data.due) {
      ageStatus.className = 'calibration-status warning';
      ageStatus.textContent = `Aviso: la última calibración fue el ${formatDate(data.last.at)}. Pasaron ${formatInterval(data.minutesSince)}; se recomienda calibrar nuevamente.`;
    } else {
      ageStatus.className = 'calibration-status success';
      ageStatus.textContent = `Última calibración: ${formatDate(data.last.at)} con patrón de ${data.last.grams} g. Próximo aviso en ${formatInterval(data.intervalMinutes - data.minutesSince)}.`;
    }
  } catch (error) {
    ageStatus.className = 'calibration-status error';
    ageStatus.textContent = error.message;
  }
}
async function run(url, payload) {
  buttons.forEach(button => { button.disabled = true; });
  const requestedAt = Date.now();
  status.className = 'calibration-status';
  status.textContent = 'Esperando confirmación de la balanza…';
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudo completar la operación.');
    status.className = 'calibration-status success';
    status.textContent = data.message;
    await loadCalibrationStatus();
  } catch (error) {
    // El ESP32 puede guardar la calibración y publicar el evento apenas
    // después del timeout de la respuesta HTTP. Confirmamos el estado real
    // antes de mostrar un error falso al operador.
    try {
      const devicesResponse = await fetch('/api/devices', { cache: 'no-store' });
      const devices = await devicesResponse.json();
      const device = devices.find(item => item.deviceId === 'balanza-usb-local');
      const savedAfterRequest = (device?.eventHistory || []).some(item => item.event === 'calibration_saved' && Date.parse(item.at) >= requestedAt);
      if (devicesResponse.ok && savedAfterRequest) {
        status.className = 'calibration-status success';
        status.textContent = 'Calibración guardada correctamente.';
        await loadCalibrationStatus();
        return;
      }
    } catch { /* Mantener el error original si no se puede consultar el dispositivo. */ }
    status.className = 'calibration-status error';
    status.textContent = error.message;
  } finally { buttons.forEach(button => { button.disabled = false; }); }
}
document.querySelector('#tare').onclick = () => run('/api/calibration/tare', {});
document.querySelector('#calibrate').onclick = () => run('/api/calibration/calibrate', { grams: Number(grams.value) });
loadCalibrationStatus();
