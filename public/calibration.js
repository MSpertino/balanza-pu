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
    // El ESP32 puede guardar la calibración y publicar el evento apenas
    // después del timeout de la respuesta HTTP. Confirmamos el estado real
    // antes de mostrar un error falso al operador.
    try {
      const devicesResponse = await fetch('/api/devices', { cache: 'no-store' });
      const devices = await devicesResponse.json();
      const device = devices.find(item => item.deviceId === 'balanza-usb-local');
      if (devicesResponse.ok && device?.lastEvent === 'calibration_saved' && device.latest?.calibrated) {
        status.className = 'calibration-status success';
        status.textContent = 'Calibración guardada correctamente.';
        return;
      }
    } catch { /* Mantener el error original si no se puede consultar el dispositivo. */ }
    status.className = 'calibration-status error';
    status.textContent = error.message;
  } finally { buttons.forEach(button => { button.disabled = false; }); }
}
document.querySelector('#tare').onclick = () => run('/api/calibration/tare', {});
document.querySelector('#calibrate').onclick = () => run('/api/calibration/calibrate', { grams: Number(grams.value) });
