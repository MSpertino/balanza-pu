import http from 'node:http';
import { appendFile, readFile, mkdir, readdir, writeFile, rename } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SerialPort } from 'serialport';
import { ReadlineParser } from '@serialport/parser-readline';
import { products, setProducts, createSession, view, action } from './src/formulation.js';
const root = fileURLToPath(new URL('.', import.meta.url));
const publicDir = resolve(root, 'public');
const dataFile = resolve(process.env.DATA_FILE || resolve(root, 'data/sessions.json'));
let state;
try {
  state = JSON.parse(await readFile(dataFile, 'utf8'));
  if (state.version !== 1 || !Array.isArray(state.sessions) || !Number.isInteger(state.nextId)) throw new Error('Formato de datos inválido');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  state = { version: 1, nextId: 1, sessions: [] };
}
const devicesFile = resolve(process.env.DEVICES_FILE || resolve(root, 'data/devices.json'));
const formulasFile = resolve(process.env.FORMULAS_FILE || resolve(root, 'data/formulas.json'));
const recordsDir = resolve(process.env.RECORDS_DIR || resolve(root, 'registros'));
try {
  const savedFormulas = JSON.parse(await readFile(formulasFile, 'utf8'));
  if (Array.isArray(savedFormulas) && savedFormulas.length) setProducts(savedFormulas);
} catch (error) {
  if (error.code !== 'ENOENT') console.error(`No se pudieron cargar las fórmulas: ${error.message}`);
}
let deviceState;
try {
  deviceState = JSON.parse(await readFile(devicesFile, 'utf8'));
  if (deviceState.version !== 1 || !Array.isArray(deviceState.devices)) throw new Error('Formato de dispositivos inválido');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  deviceState = { version: 1, devices: [] };
}
const localSerialPath = process.env.SERIAL_PORT || 'COM6';
const localDeviceId = 'balanza-usb-local';
const localDeviceToken = 'local-usb-token';
const allowSimulation = process.env.ALLOW_SIMULATION === '1';
function usableHardwareWeightKg(value) {
  const weightKg = Number(value);
  return Number.isFinite(weightKg) ? Math.max(0, weightKg) : null;
}
let localSerialPort;
let serialReconnectTimer;
let ledProfileCommand = null;
let calibrationInProgress = false;

function ensureLocalDevice() {
  let device = deviceState.devices.find(item => item.deviceId === localDeviceId);
  if (!device) {
    device = { deviceId: localDeviceId, token: localDeviceToken, name: 'Balanza USB local', firmware: 'serial-local', createdAt: new Date().toISOString() };
    deviceState.devices.push(device);
  }
  return device;
}

function ingestSerialLine(line) {
  const text = line.trim();
  if (!text.startsWith('{')) return;
  try {
    const input = JSON.parse(text);
    const device = ensureLocalDevice();
    const now = new Date().toISOString();
    if (input.event) {
      device.eventSequence = (device.eventSequence || 0) + 1;
      device.lastEvent = input.event;
      device.lastEventAt = now;
      device.lastEventSequence = device.eventSequence;
      device.eventHistory = [...(device.eventHistory || []), { event: input.event, at: now, sequence: device.eventSequence }].slice(-50);
      console.log(`USB EVENT <- ${input.event}`);
    }
    const grams = input.g !== null && input.g !== undefined && Number.isFinite(Number(input.g)) ? Number(input.g) : null;
    device.lastSeenAt = now;
    device.latest = {
      weightKg: grams == null ? null : grams / 1000,
      stable: Boolean(input.stable),
      calibrated: Boolean(input.calibrated),
      tared: Boolean(input.tared),
      button: Boolean(input.btn),
      raw: input.raw ?? null,
      ledProfile: Boolean(input.led_profile),
      ledLit: Number.isFinite(Number(input.led_lit)) ? Number(input.led_lit) : null,
      ledGrams: Number.isFinite(Number(input.led_grams)) ? Number(input.led_grams) : null,
      uptimeMs: null,
      receivedAt: now,
      source: 'USB'
    };
  } catch { /* Ignorar líneas parciales o mensajes no JSON del monitor. */ }
}

function startLocalSerial() {
  if (localSerialPort && (localSerialPort.isOpen || localSerialPort.opening)) return;
  localSerialPort = new SerialPort({ path: localSerialPath, baudRate: 115200, autoOpen: false, rtscts: false, hupcl: false });
  const parser = localSerialPort.pipe(new ReadlineParser({ delimiter: '\n' }));
  parser.on('data', ingestSerialLine);
  const reconnect = () => {
    localSerialPort = null;
    clearTimeout(serialReconnectTimer);
    serialReconnectTimer = setTimeout(startLocalSerial, 2000);
  };
  localSerialPort.on('error', error => {
    console.error(`Balanza USB ${localSerialPath}: ${error.message}`);
    reconnect();
  });
  localSerialPort.on('close', reconnect);
  localSerialPort.open(error => {
    if (error) {
      console.error(`No se pudo abrir ${localSerialPath}. Cerrá el monitor serie para usar la lectura USB local.`);
      reconnect();
    }
    else {
      console.log(`Balanza USB local conectada en ${localSerialPath}`);
      ledProfileCommand = null;
      sendLedProfile();
      // No tocar DTR/RTS: en algunas placas CP210x eso fuerza DOWNLOAD_BOOT.
    }
  });
}
function sendHardwareTare() {
  return new Promise((resolve, reject) => {
    if (!localSerialPort?.isOpen) return reject(new Error('La balanza USB no está conectada.'));
    localSerialPort.write('T\n', error => error ? reject(error) : resolve());
  });
}
function sendSerialCommand(command) {
  return new Promise((resolve, reject) => {
    if (!localSerialPort?.isOpen) return reject(new Error('La balanza USB no está conectada.'));
    localSerialPort.write(`${command}\n`, error => error ? reject(error) : resolve());
  });
}
function sendLedProfile(minKg = null, targetKg = null, maxKg = null, force = false) {
  const command = minKg == null || targetKg == null || maxKg == null
    ? 'L 0 0 0'
    : `L ${(Number(minKg) * 1000).toFixed(3)} ${(Number(targetKg) * 1000).toFixed(3)} ${(Number(maxKg) * 1000).toFixed(3)}`;
  if (calibrationInProgress || (!force && command === ledProfileCommand) || !localSerialPort?.isOpen) return;
  console.log(`LED PROFILE -> ${command}`);
  localSerialPort.write(`${command}\n`, error => {
    if (error) console.error(`No se pudo actualizar la tira LED: ${error.message}`);
    else ledProfileCommand = command;
  });
}
function syncLedProfile(sessionView, force = false) {
  sendLedProfile(sessionView?.currentStep ? sessionView.minKg : null, sessionView?.currentStep?.targetKg, sessionView?.currentStep ? sessionView.maxKg : null, force);
}
function waitForSerialEvent(eventNames, after, timeoutMs = 7000) {
  return new Promise(resolve => {
    const expected = new Set(Array.isArray(eventNames) ? eventNames : [eventNames]);
    const startedAt = Date.parse(typeof after === 'string' ? after : after.at);
    const startedSequence = typeof after === 'string' ? 0 : after.sequence || 0;
    const check = () => {
      const device = deviceState.devices.find(item => item.deviceId === localDeviceId);
      const eventAt = device?.lastEventAt ? Date.parse(device.lastEventAt) : 0;
      const recentEvent = (device?.eventHistory || []).find(item => expected.has(item.event) && (item.sequence > startedSequence || Date.parse(item.at) > startedAt));
      if (recentEvent) return resolve(recentEvent.event);
      if (expected.has(device?.lastEvent) && (device.lastEventSequence > startedSequence || eventAt > startedAt)) return resolve(device.lastEvent);
      if (Date.now() - startedAt >= timeoutMs) return resolve(false);
      setTimeout(check, 100);
    };
    check();
  });
}
function waitForHardwareTare(after, timeoutMs = 6000) {
  return new Promise(resolve => {
    const startedAt = Date.parse(after);
    const check = () => {
      const device = deviceState.devices.find(item => item.deviceId === localDeviceId);
      const receivedAt = device?.latest?.receivedAt ? Date.parse(device.latest.receivedAt) : 0;
      if (device?.latest?.tared && device.latest.weightKg != null && receivedAt > startedAt) return resolve(device);
      if (Date.now() - startedAt >= timeoutMs) return resolve(null);
      setTimeout(check, 100);
    };
    check();
  });
}
async function persist(next) {
  await mkdir(dirname(dataFile), { recursive: true });
  await writeFile(`${dataFile}.tmp`, JSON.stringify(next, null, 2), 'utf8');
  await rename(`${dataFile}.tmp`, dataFile);
  state = next;
}
async function persistDevices(next) {
  await mkdir(dirname(devicesFile), { recursive: true });
  await writeFile(`${devicesFile}.tmp`, JSON.stringify(next, null, 2), 'utf8');
  await rename(`${devicesFile}.tmp`, devicesFile);
  deviceState = next;
}
async function persistFormulas(next) {
  await mkdir(dirname(formulasFile), { recursive: true });
  await writeFile(`${formulasFile}.tmp`, JSON.stringify(next, null, 2), 'utf8');
  await rename(`${formulasFile}.tmp`, formulasFile);
  setProducts(next);
}
function formatRecordDate(value) {
  return new Date(value).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
}
function formatRecordKg(value) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  return `${Number(value).toLocaleString('es-AR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} kg`;
}
function hasRecordKg(value) {
  return value != null && Number.isFinite(Number(value));
}
function completionLines(session) {
  const finishedAt = session.finishedAt || new Date().toISOString();
  const lines = [
    '============================================================',
    `FORMULACIÓN ${session.id}`,
    '============================================================',
    `Inicio: ${formatRecordDate(session.startedAt)}`,
    `Fin: ${formatRecordDate(finishedAt)}`,
    `Operador: ${session.operator}`,
    `Fórmula SAP: ${session.productCode} · ${session.productName}`,
    `Poliol cargado: ${formatRecordKg(session.polyolKg)}`,
    '',
    'MATERIALES:',
    '------------------------------------------------------------'
  ];
  const isocyanateLines = [
    ['Isocianato de referencia', session.isocyanateReferenceKg],
    ['Isocianato sugerido', session.isocyanateSuggestedKg],
    ['Isocianato cargado', session.isocyanateKg],
    ['Diferencia de isocianato', session.isocyanateDifferenceKg]
  ];
  const insertAt = lines.findIndex(line => line === '');
  lines.splice(insertAt, 0, ...isocyanateLines.filter(([, value]) => hasRecordKg(value)).map(([label, value]) => `${label}: ${formatRecordKg(value)}`));
  for (const entry of session.entries) {
    const minimum = entry.targetKg * (1 - entry.tolerancePct / 100);
    const maximum = entry.targetKg * (1 + entry.tolerancePct / 100);
    lines.push(`  ${String(entry.name || entry.material).toUpperCase()}`);
    lines.push(`  Objetivo: ${formatRecordKg(entry.targetKg)} | Rango: ${formatRecordKg(minimum)} a ${formatRecordKg(maximum)}`);
    lines.push(`  Real: ${formatRecordKg(entry.weightKg)} | Tara: ${formatRecordKg(entry.tareBeforeKg)} | Resultado: ${entry.voidedAt ? 'ANULADO' : 'OK'} | Registrado: ${formatRecordDate(entry.recordedAt)}`);
  }
  return lines;
}
async function appendCompletionRecord(session) {
  const finishedAt = session.finishedAt || new Date().toISOString();
  const monthFile = resolve(recordsDir, `${finishedAt.slice(0, 7)}.txt`);
  const lines = completionLines(session);
  await mkdir(recordsDir, { recursive: true });
  let existing = '';
  try { existing = await readFile(monthFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (existing.includes(`FORMULACIÓN ${session.id}`) || existing.includes(`FORMULACION ${session.id}`)) return false;
  await appendFile(monthFile, `${lines.join('\n')}\n\n`, 'utf8');
  return true;
}
async function backfillCompletionRecords() {
  await mkdir(recordsDir, { recursive: true });
  const sessions = state.sessions
    .filter(item => item.status === 'FINALIZADA' && item.finishedAt)
    .sort((a, b) => Date.parse(a.finishedAt) - Date.parse(b.finishedAt));
  for (const session of sessions) await appendCompletionRecord(session);
}
function normalizeFormula(input) {
  const code = String(input.code || '').trim().toUpperCase();
  const name = String(input.name || '').trim();
  const referencePolyolKg = Number(input.referencePolyolKg);
  const referenceIsocyanateKg = Number(input.referenceIsocyanateKg);
  const formula = Array.isArray(input.formula) ? input.formula.map(item => ({
    material: String(item.material || '').trim().toUpperCase(),
    name: String(item.name || '').trim(),
    referenceKg: Number(item.referenceKg),
    tolerancePct: Number(item.tolerancePct)
  })) : [];
  if (!/^[A-Z0-9_-]{2,32}$/.test(code)) throw new Error('El código SAP debe tener entre 2 y 32 caracteres válidos.');
  if (!name) throw new Error('Ingresá el nombre de la fórmula.');
  if (!Number.isFinite(referencePolyolKg) || referencePolyolKg <= 0) throw new Error('La referencia de poliol debe ser mayor que 0.');
  if (!Number.isFinite(referenceIsocyanateKg) || referenceIsocyanateKg <= 0) throw new Error('La referencia de isocianato debe ser mayor que 0.');
  if (!formula.length) throw new Error('Agregá al menos un material.');
  formula.forEach((item, index) => {
    if (!item.material || !item.name) throw new Error(`Completá el material ${index + 1}.`);
    if (!Number.isFinite(item.referenceKg) || item.referenceKg <= 0) throw new Error(`La cantidad del material ${index + 1} debe ser mayor que 0.`);
    if (!Number.isFinite(item.tolerancePct) || item.tolerancePct < 0 || item.tolerancePct > 100) throw new Error(`La tolerancia del material ${index + 1} debe estar entre 0 y 100%.`);
  });
  return { code, name, referencePolyolKg, referenceIsocyanateKg, formula };
}
function deviceView(device) {
  const lastSeenMs = device.lastSeenAt ? Date.now() - Date.parse(device.lastSeenAt) : Infinity;
  return { ...device, token: undefined, status: lastSeenMs <= 15000 ? 'ONLINE' : device.lastSeenAt ? 'OFFLINE' : 'NUNCA CONECTADO' };
}
function deviceAuth(req, device) {
  const token = req.headers['x-device-token'];
  return typeof token === 'string' && token.length > 0 && token === device.token;
}
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function body(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 16384) throw new Error('Solicitud demasiado grande.');
  }
  try { return text ? JSON.parse(text) : {}; } catch { throw new Error('JSON inválido.'); }
}
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
function exportRows(sessions) {
  const rows = [['formulacion', 'inicio', 'fin', 'operador', 'producto_sap', 'poliol_cargado_kg', 'isocianato_referencia_kg', 'isocianato_sugerido_kg', 'isocianato_cargado_kg', 'isocianato_diferencia_kg', 'material', 'peso_kg', 'objetivo_kg', 'minimo_kg', 'maximo_kg', 'tara_kg', 'resultado', 'fecha', 'estado']];
  for (const s of sessions) for (const e of s.entries) rows.push([s.id, s.startedAt, s.finishedAt || '', s.operator, s.productCode, s.polyolKg, s.isocyanateReferenceKg ?? '', s.isocyanateSuggestedKg ?? '', s.isocyanateKg ?? '', s.isocyanateDifferenceKg ?? '', e.material, e.weightKg, e.targetKg, e.targetKg * (1 - e.tolerancePct / 100), e.targetKg * (1 + e.tolerancePct / 100), e.tareBeforeKg, e.voidedAt ? 'ANULADO' : 'OK', e.recordedAt, s.status]);
  return rows;
}
async function api(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/devices') return json(res, 200, deviceState.devices.map(deviceView));
  if (req.method === 'POST' && pathname === '/api/devices/register') {
    const input = await body(req);
    const deviceId = String(input.deviceId || '').trim();
    const token = String(input.token || '').trim();
    if (!/^[A-Za-z0-9_-]{2,64}$/.test(deviceId)) return json(res, 400, { error: 'deviceId inválido.' });
    if (token.length < 8) return json(res, 400, { error: 'El token del dispositivo debe tener al menos 8 caracteres.' });
    const existing = deviceState.devices.find(device => device.deviceId === deviceId);
    if (existing && existing.token !== token) return json(res, 401, { error: 'Token de dispositivo incorrecto.' });
    const device = existing || { deviceId, token, name: deviceId, createdAt: new Date().toISOString() };
    device.name = String(input.name || device.name || deviceId).slice(0, 80);
    device.firmware = String(input.firmware || 'desconocido').slice(0, 40);
    if (!existing) await persistDevices({ ...deviceState, devices: [...deviceState.devices, device] });
    return json(res, existing ? 200 : 201, { deviceId: device.deviceId, name: device.name, registered: true });
  }
  const deviceMatch = pathname.match(/^\/api\/devices\/([^/]+)\/(telemetry|heartbeat)$/);
  if (req.method === 'POST' && deviceMatch) {
    const device = deviceState.devices.find(item => item.deviceId === deviceMatch[1]);
    if (!device) return json(res, 404, { error: 'Dispositivo no registrado.' });
    if (!deviceAuth(req, device)) return json(res, 401, { error: 'Token de dispositivo inválido.' });
    const input = await body(req);
    if (input.weightKg != null && (!Number.isFinite(Number(input.weightKg)) || Number(input.weightKg) < 0)) return json(res, 400, { error: 'weightKg inválido.' });
    device.lastSeenAt = new Date().toISOString();
    device.latest = { weightKg: input.weightKg == null ? null : Number(input.weightKg), stable: Boolean(input.stable), calibrated: Boolean(input.calibrated), tared: Boolean(input.tared), button: Boolean(input.button), raw: input.raw ?? null, uptimeMs: input.uptimeMs ?? null, receivedAt: device.lastSeenAt };
    await persistDevices(deviceState);
    return json(res, 200, { accepted: true, serverTime: device.lastSeenAt });
  }
  if (req.method === 'POST' && pathname === '/api/calibration/tare') {
    const requestedAt = new Date().toISOString();
    const eventSequence = ensureLocalDevice().eventSequence || 0;
    calibrationInProgress = true;
    try {
      await sendSerialCommand('T');
      if (!await waitForSerialEvent('tare_done', { at: requestedAt, sequence: eventSequence })) return json(res, 409, { error: 'La balanza no confirmó la tara.' });
      return json(res, 200, { ok: true, message: 'Tara completada.' });
    } catch (error) { return json(res, 409, { error: error.message }); }
    finally { calibrationInProgress = false; }
  }
  if (req.method === 'POST' && pathname === '/api/calibration/calibrate') {
    const input = await body(req);
    const grams = Number(input.grams);
    if (!Number.isFinite(grams) || grams <= 0 || grams > 1000000) return json(res, 400, { error: 'Ingresá un peso conocido válido en gramos.' });
    const requestedAt = new Date().toISOString();
    const eventSequence = ensureLocalDevice().eventSequence || 0;
    calibrationInProgress = true;
    try {
      await sendSerialCommand(`C ${grams}`);
      let event = await waitForSerialEvent(['calibration_saved', 'calibration_active_but_not_saved', 'calibration_failed_no_signal', 'tare_required', 'busy', 'operation_timeout', 'invalid_reference_grams'], { at: requestedAt, sequence: eventSequence }, 12000);
      // Recuperación ante una confirmación que llegó mientras se actualizaba
      // la telemetría: si el ESP32 informa calibration_saved y ya publicó una
      // lectura calibrada posterior al comando, el resultado es exitoso.
      if (!event) {
        const device = ensureLocalDevice();
        if (device.lastEvent === 'calibration_saved' && device.latest?.calibrated) event = 'calibration_saved';
      }
      if (event === 'calibration_saved') return json(res, 200, { ok: true, message: 'Calibración guardada.' });
      const messages = {
        calibration_active_but_not_saved: 'La calibración se aplicó, pero no se pudo guardar en la memoria del ESP32.',
        calibration_failed_no_signal: 'No se detectó diferencia de peso. Verificá que la masa esté colocada después de tarar.',
        tare_required: 'Primero hay que tarar la celda vacía.',
        busy: 'La balanza todavía estaba procesando una operación anterior. Esperá unos segundos y reintentá.',
        operation_timeout: 'La balanza tardó demasiado. Verificá que el peso esté quieto.',
        invalid_reference_grams: 'El peso conocido ingresado no es válido.'
      };
      return json(res, 409, { error: messages[event] || 'La balanza no confirmó la calibración. Revisá la conexión USB y reintentá.' });
    } catch (error) { return json(res, 409, { error: error.message }); }
    finally { calibrationInProgress = false; }
  }
  if (req.method === 'GET' && pathname === '/api/products') return json(res, 200, products);
  if (req.method === 'GET' && pathname === '/api/formulas') return json(res, 200, products);
  if (req.method === 'GET' && pathname === '/api/history') {
    const query = new URL(req.url, 'http://127.0.0.1').searchParams;
    const formula = String(query.get('formula') || '').trim().toUpperCase();
    const from = String(query.get('from') || '').trim();
    const to = String(query.get('to') || '').trim();
    const validDate = value => !value || /^\d{4}-\d{2}-\d{2}$/.test(value);
    if (!validDate(from) || !validDate(to)) return json(res, 400, { error: 'Las fechas deben tener formato AAAA-MM-DD.' });
    const history = state.sessions
      .filter(session => session.status === 'FINALIZADA' && session.finishedAt)
      .filter(session => {
        if (!formula) return true;
        const searchable = [session.id, session.productCode, session.productName]
          .map(value => String(value || '').toUpperCase())
          .join(' ');
        return searchable.includes(formula);
      })
      .filter(session => !from || session.finishedAt.slice(0, 10) >= from)
      .filter(session => !to || session.finishedAt.slice(0, 10) <= to)
      .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))
      .map(session => ({
        id: session.id,
        formulaCode: session.productCode,
        formulaName: session.productName,
        operator: session.operator,
        startedAt: session.startedAt,
        finishedAt: session.finishedAt,
        polyolKg: session.polyolKg,
        isocyanateReferenceKg: session.isocyanateReferenceKg ?? null,
        isocyanateSuggestedKg: session.isocyanateSuggestedKg ?? null,
        isocyanateKg: session.isocyanateKg ?? null,
        isocyanateDifferenceKg: session.isocyanateDifferenceKg ?? null,
        materials: session.entries.filter(entry => !entry.voidedAt).map(entry => ({
          name: entry.name,
          weightKg: entry.weightKg,
          targetKg: entry.targetKg,
          minKg: entry.targetKg * (1 - entry.tolerancePct / 100),
          maxKg: entry.targetKg * (1 + entry.tolerancePct / 100),
          tareKg: entry.tareBeforeKg,
          result: 'OK'
        }))
      }));
    return json(res, 200, history);
  }
  if (req.method === 'GET' && pathname === '/api/records') {
    let files = [];
    try { files = await readdir(recordsDir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return json(res, 200, files.filter(file => /^\d{4}-\d{2}\.txt$/.test(file)).sort().reverse());
  }
  const monthlyCsvMatch = pathname.match(/^\/api\/records\/(\d{4}-\d{2})\.csv$/);
  if (req.method === 'GET' && monthlyCsvMatch) {
    const month = monthlyCsvMatch[1];
    const sessions = state.sessions.filter(session => session.status === 'FINALIZADA' && session.finishedAt?.startsWith(month));
    const rows = exportRows(sessions);
    const download = new URL(req.url, 'http://localhost').searchParams.get('download') === '1';
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', ...(download ? { 'Content-Disposition': `attachment; filename="${month}.csv"` } : {}) });
    return res.end('\uFEFF' + rows.map(row => row.map(csvCell).join(';')).join('\r\n'));
  }
  const recordMatch = pathname.match(/^\/api\/records\/(\d{4}-\d{2}\.txt)$/);
  if (req.method === 'GET' && recordMatch) {
    try {
      const content = await readFile(resolve(recordsDir, recordMatch[1]), 'utf8');
      const download = new URL(req.url, 'http://localhost').searchParams.get('download') === '1';
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...(download ? { 'Content-Disposition': `attachment; filename="${recordMatch[1]}"` } : {}) });
      return res.end(content);
    } catch (error) {
      if (error.code === 'ENOENT') return json(res, 404, { error: 'Registro mensual inexistente.' });
      throw error;
    }
  }
  const formulaMatch = pathname.match(/^\/api\/formulas\/([^/]+)$/);
  if (req.method === 'DELETE' && formulaMatch) {
    const code = decodeURIComponent(formulaMatch[1]).toUpperCase();
    if (!products.some(item => item.code === code)) return json(res, 404, { error: 'Fórmula inexistente.' });
    const next = products.filter(item => item.code !== code);
    await persistFormulas(next);
    return json(res, 200, { deleted: code });
  }
  if (req.method === 'POST' && pathname === '/api/formulas') {
    const formula = normalizeFormula(await body(req));
    const next = [...products.filter(item => item.code !== formula.code), formula].sort((a, b) => a.code.localeCompare(b.code));
    await persistFormulas(next);
    return json(res, 200, formula);
  }
  if (req.method === 'GET' && pathname === '/api/sessions') return json(res, 200, state.sessions.map(view));
  if (req.method === 'POST' && pathname === '/api/sessions') {
    const session = createSession(await body(req), state.nextId);
    await persist({ ...state, nextId: state.nextId + 1, sessions: [...state.sessions, session] });
    const sessionView = view(session);
    syncLedProfile(sessionView, true);
    return json(res, 201, sessionView);
  }
  const liveMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/live-weight$/);
  if (req.method === 'POST' && liveMatch) {
    const index = state.sessions.findIndex(s => s.id === liveMatch[1]);
    if (index < 0) return json(res, 404, { error: 'Formulación inexistente.' });
    const recent = item => item.lastSeenAt && Date.now() - Date.parse(item.lastSeenAt) <= 2000 && item.latest?.weightKg != null;
    const device = deviceState.devices.find(item => item.deviceId === localDeviceId && recent(item)) || deviceState.devices.find(recent);
    if (!device) return json(res, 409, { error: 'No hay una lectura reciente de la balanza.' });
    const session = structuredClone(state.sessions[index]);
    const weightKg = usableHardwareWeightKg(device.latest.weightKg);
    if (weightKg == null) return json(res, 409, { error: 'La balanza todavía no entregó un peso válido.' });
    action(session, 'simulate', { weightKg });
    session.scaleStable = Boolean(device.latest.stable);
    session.scaleReceivedAt = device.latest.receivedAt;
    session.scaleSource = 'USB';
    const next = structuredClone(state); next.sessions[index] = session; await persist(next);
    const sessionView = view(session);
    syncLedProfile(sessionView);
    return json(res, 200, sessionView);
  }
  const liveViewMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/live$/);
  if (req.method === 'GET' && liveViewMatch) {
    const index = state.sessions.findIndex(s => s.id === liveViewMatch[1]);
    if (index < 0) return json(res, 404, { error: 'Formulación inexistente.' });
    const recent = item => item.lastSeenAt && Date.now() - Date.parse(item.lastSeenAt) <= 2000 && item.latest?.weightKg != null;
    const device = deviceState.devices.find(item => item.deviceId === localDeviceId && recent(item)) || deviceState.devices.find(recent);
    if (!device) return json(res, 409, { error: 'No hay una lectura reciente de la balanza.' });
    const session = structuredClone(state.sessions[index]);
    const weightKg = usableHardwareWeightKg(device.latest.weightKg);
    if (weightKg == null) return json(res, 409, { error: 'La balanza todavía no entregó un peso válido.' });
    session.simulatedWeightKg = weightKg;
    session.scaleStable = Boolean(device.latest.stable);
    session.scaleReceivedAt = device.latest.receivedAt;
    session.scaleSource = 'USB';
    const sessionView = view(session);
    syncLedProfile(sessionView);
    return json(res, 200, sessionView);
  }
  const match = pathname.match(/^\/api\/sessions\/([^/]+)(?:\/(simulate|zero|record|reset|finish))?$/);
  if (match) {
    const index = state.sessions.findIndex(s => s.id === match[1]);
    if (index < 0) return json(res, 404, { error: 'Formulación inexistente.' });
    if (req.method === 'GET' && !match[2]) {
      const sessionView = view(state.sessions[index]);
      syncLedProfile(sessionView, true);
      return json(res, 200, sessionView);
    }
    if (req.method === 'POST' && match[2]) {
      if (match[2] === 'simulate' && !allowSimulation) return json(res, 403, { error: 'La simulación está deshabilitada. Usá la balanza USB real.' });
      if (match[2] === 'record' && !allowSimulation && state.sessions[index].scaleSource !== 'USB') {
        return json(res, 409, { error: 'No se puede registrar: la lectura no proviene de la balanza USB.' });
      }
      const session = structuredClone(state.sessions[index]);
      if (match[2] === 'zero' && !allowSimulation) {
        const requestedAt = new Date().toISOString();
        const eventSequence = ensureLocalDevice().eventSequence || 0;
        try {
          await sendHardwareTare();
          // El evento tare_done es la confirmación de la operación en el
          // firmware. No exigir además que la siguiente telemetría ya traiga
          // tared=true, porque puede llegar unos milisegundos después.
          if (!await waitForSerialEvent('tare_done', { at: requestedAt, sequence: eventSequence })) {
            return json(res, 409, { error: 'La balanza no confirmó la tara. Revisá que el HX711 esté respondiendo.' });
          }
          // La línea del evento tare_done no incluye peso (g=null). Esperar
          // la siguiente telemetría evita confundir ese evento con una
          // lectura inválida y conserva la confirmación de la tara.
          const device = await waitForHardwareTare(requestedAt, 2000);
          if (!device) {
            return json(res, 409, { error: 'La tara fue confirmada, pero todavía no llegó una lectura de la balanza.' });
          }
          const weightKg = usableHardwareWeightKg(device.latest.weightKg);
          if (weightKg == null) return json(res, 409, { error: 'La balanza todavía no entregó un peso válido.' });
          action(session, 'simulate', { weightKg });
          session.scaleStable = Boolean(device.latest.stable);
          // La confirmación tare_done acaba de llegar; la muestra usada para
          // guardar el offset corresponde a esta operación aunque su sello
          // de telemetría haya sido emitido unos instantes antes.
          session.scaleReceivedAt = new Date().toISOString();
          session.scaleSource = 'USB';
        } catch (error) {
          return json(res, 409, { error: error.message || 'No se pudo enviar la tara a la balanza USB.' });
        }
      }
      action(session, match[2], await body(req));
      const next = structuredClone(state);
      next.sessions[index] = session;
      await persist(next);
      if (match[2] === 'finish') await appendCompletionRecord(session);
      const sessionView = view(session);
      syncLedProfile(sessionView);
      return json(res, 200, sessionView);
    }
  }
  if (req.method === 'GET' && pathname === '/api/export.csv') {
    const rows = exportRows(state.sessions);
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="pesadas.csv"' });
    return res.end('\uFEFF' + rows.map(row => row.map(csvCell).join(';')).join('\r\n'));
  }
  return json(res, 404, { error: 'Ruta no encontrada.' });
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
let queue = Promise.resolve();
const server = http.createServer((req, res) => {
  queue = queue.then(async () => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url.pathname);
      const file = resolve(publicDir, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
      if (!file.startsWith(publicDir + sep)) return json(res, 403, { error: 'Acceso denegado.' });
      let content;
      try { content = await readFile(file); } catch { return json(res, 404, { error: 'Recurso no encontrado.' }); }
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' });
      res.end(content);
    } catch (error) {
      if (error.code) console.error(error);
      json(res, error.code ? 500 : 400, { error: error.code ? 'No se pudo guardar la operación. Revisá el servidor.' : error.message });
    }
  }).catch(console.error);
});
const host = process.env.HOST || '127.0.0.1';
await backfillCompletionRecords();
server.listen(Number(process.env.PORT || 3000), host, () => console.log(`Balanza local: http://${host}:${server.address().port}`));
startLocalSerial();
