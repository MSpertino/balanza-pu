import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test('API bloquea exceso, conserva datos al reiniciar y serializa creaciones', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'balanza-test-'));
  let child;
  async function start() {
    child = spawn(process.execPath, ['server.js'], { env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_FILE: join(dir, 'sessions.json'), DEVICES_FILE: join(dir, 'devices.json'), RECORDS_DIR: join(dir, 'registros'), ALLOW_SIMULATION: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    return await new Promise((resolve, reject) => {
      let out = '', errors = '';
      const timer = setTimeout(() => reject(new Error('Timeout de inicio: ' + errors)), 10000);
      child.stderr.on('data', c => { errors += c; });
      child.stdout.on('data', c => { out += c; const match = out.match(/http:\/\/127.0.0.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Servidor terminó ${code}: ${errors}`)); });
    });
  }
  async function stop() { const exited = once(child, 'exit'); child.kill(); await exited; child = null; }
  try {
    let url = await start();
    const post = (path, data) => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const input = { productCode: 'SAP-001', polyolKg: 190, isocyanateKg: 190 };
    const sessions = await Promise.all([post('/api/sessions', input), post('/api/sessions', input)]).then(rs => Promise.all(rs.map(r => r.json())));
    assert.notEqual(sessions[0].id, sessions[1].id);
    const path = '/api/sessions/' + sessions[0].id;
    await post(path + '/select-material', { stepIndex: 0 });
    await post(path + '/simulate', { weightKg: 9.9 });
    assert.equal((await post(path + '/record', { expectedMaterial: 'MAT-AGUA' })).status, 400);
    assert.equal((await post(path + '/zero', {})).status, 200);
    assert.equal((await post(path + '/finish', {})).status, 400);
    await post(path + '/simulate', { weightKg: 12.4 });
    assert.equal((await post(path + '/record', { expectedMaterial: 'MAT-AGUA' })).status, 200);
    assert.equal((await fetch(url + '/')).status, 200);
    assert.equal((await fetch(url + '/missing')).status, 404);
    await stop(); url = await start();
    const recovered = await fetch(url + path).then(r => r.json());
    assert.equal(recovered.entries[0].weightKg, 2.5); assert.equal(recovered.currentWeightKg, 0);
    assert.equal(recovered.validations.length, 0);
    const csv = await fetch(url + '/api/export.csv').then(r => r.text()); assert.ok(csv.includes('MAT-AGUA'));
    const registration = await post('/api/devices/register', { deviceId: 'balanza-test', token: 'test-device-token', firmware: 'test' });
    assert.equal(registration.status, 201);
    const telemetry = await fetch(url + '/api/devices/balanza-test/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Token': 'test-device-token' }, body: JSON.stringify({ weightKg: 0.5, stable: true, calibrated: true, tared: true }) });
    assert.equal(telemetry.status, 200);
    const devices = await fetch(url + '/api/devices').then(r => r.json());
    assert.equal(devices[0].status, 'ONLINE'); assert.equal(devices[0].latest.weightKg, 0.5); assert.equal(devices[0].token, undefined);
    const unauthorized = await fetch(url + '/api/devices/balanza-test/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Token': 'wrong-token' }, body: JSON.stringify({ weightKg: 1 }) });
    assert.equal(unauthorized.status, 401);
    const live = await fetch(url + path + '/live-weight', { method: 'POST' });
    assert.equal(live.status, 200); assert.equal((await live.json()).currentWeightKg, 0.5);
    const stored = JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8')); assert.equal(stored.sessions.length, 2);
  } finally {
    if (child) await stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('el backfill es append-only, idempotente y conserva líneas manuales', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'balanza-record-restart-test-'));
  let child;
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_FILE: join(dir, 'sessions.json'), DEVICES_FILE: join(dir, 'devices.json'), RECORDS_DIR: join(dir, 'registros'), ALLOW_SIMULATION: '1' };
  const start = async () => {
    child = spawn(process.execPath, ['server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    return await new Promise((resolve, reject) => {
      let output = '', errors = '';
      const timer = setTimeout(() => reject(new Error('Timeout de inicio: ' + errors)), 10000);
      child.stderr.on('data', chunk => { errors += chunk; });
      child.stdout.on('data', chunk => { output += chunk; const match = output.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Servidor terminó ${code}: ${errors}`)); });
    });
  };
  const stop = async () => { const exited = once(child, 'exit'); child.kill(); await exited; child = null; };
  try {
    let url = await start();
    const post = (path, data) => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const session = await post('/api/sessions', { productCode: 'SAP-001', polyolKg: 190, isocyanateKg: 190 }).then(response => response.json());
    const path = `/api/sessions/${session.id}`;
    await post(path + '/select-material', { stepIndex: 0 });
    await post(path + '/zero', {});
    await post(path + '/simulate', { weightKg: 2.5 });
    await post(path + '/record', { expectedMaterial: 'MAT-AGUA' });
    await post(path + '/select-material', { stepIndex: 1 });
    await post(path + '/zero', {});
    await post(path + '/simulate', { weightKg: 0.5 });
    await post(path + '/record', { expectedMaterial: 'MAT-ADITIVO' });
    const finished = await post(path + '/finish', {}).then(response => response.json());
    const month = finished.finishedAt.slice(0, 7);
    const response = await fetch(url + `/api/records/${month}.txt`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /FORMUL/);
    await assert.rejects(() => readFile(join(dir, 'registros', `${month}.txt`)), { code: 'ENOENT' });
    await stop();
    url = await start();
    const afterRestart = await fetch(url + `/api/records/${month}.txt`);
    assert.equal(afterRestart.status, 200);
    assert.match(await afterRestart.text(), /FORMUL/);
    await stop();
  } finally {
    if (child) await stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('bloquea la simulación por defecto', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'balanza-simulation-test-'));
  let child;
  try {
    child = spawn(process.execPath, ['server.js'], { env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_FILE: join(dir, 'sessions.json'), DEVICES_FILE: join(dir, 'devices.json'), RECORDS_DIR: join(dir, 'registros'), ALLOW_SIMULATION: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const url = await new Promise((resolve, reject) => {
      let out = '', errors = '';
      const timer = setTimeout(() => reject(new Error('Timeout de inicio: ' + errors)), 10000);
      child.stderr.on('data', c => { errors += c; });
      child.stdout.on('data', c => { out += c; const match = out.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Servidor terminó ${code}: ${errors}`)); });
    });
    const input = { productCode: 'SAP-001', polyolKg: 190, isocyanateKg: 190 };
    const session = await fetch(url + '/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }).then(r => r.json());
    const response = await fetch(url + `/api/sessions/${session.id}/simulate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ weightKg: 2.5 }) });
    assert.equal(response.status, 403);
  } finally {
    if (child) { child.kill(); await once(child, 'exit'); }
    await rm(dir, { recursive: true, force: true });
  }
});

test('guarda resumen mensual y amplía el CSV al finalizar', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'balanza-record-test-'));
  let child;
  try {
    child = spawn(process.execPath, ['server.js'], { env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_FILE: join(dir, 'sessions.json'), DEVICES_FILE: join(dir, 'devices.json'), RECORDS_DIR: join(dir, 'registros'), ALLOW_SIMULATION: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const url = await new Promise((resolve, reject) => {
      let out = '', errors = '';
      const timer = setTimeout(() => reject(new Error('Timeout de inicio: ' + errors)), 10000);
      child.stderr.on('data', c => { errors += c; });
      child.stdout.on('data', c => { out += c; const match = out.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Servidor terminó ${code}: ${errors}`)); });
    });
    const post = (path, data) => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const created = await post('/api/sessions', { productCode: 'SAP-001', polyolKg: 190, isocyanateKg: 190 }).then(r => r.json());
    const path = `/api/sessions/${created.id}`;
    await post(path + '/select-material', { stepIndex: 0 });
    await post(path + '/zero', {});
    await post(path + '/simulate', { weightKg: 2.5 });
    await post(path + '/record', { expectedMaterial: 'MAT-AGUA' });
    await post(path + '/select-material', { stepIndex: 1 });
    await post(path + '/zero', {});
    await post(path + '/simulate', { weightKg: 0.5 });
    await post(path + '/record', { expectedMaterial: 'MAT-ADITIVO' });
    const finished = await post(path + '/finish', {}).then(r => r.json());
    const month = finished.finishedAt.slice(0, 7);
    const summaryResponse = await fetch(url + `/api/records/${month}.txt`);
    assert.equal(summaryResponse.status, 200);
    const summary = await summaryResponse.text();
    const eventDay = finished.finishedAt.slice(0, 10).replaceAll('-', '');
    const eventsResponse = await fetch(url + `/api/events/${eventDay}.txt`);
    assert.equal(eventsResponse.status, 200);
    const events = await eventsResponse.text();
    assert.match(events, /TARA/);
    assert.match(summary, /FORMULACIÓN/);
    assert.match(summary, /Poliol cargado/);
    assert.match(summary, /Tara/);
    const recordFiles = await fetch(url + '/api/records').then(r => r.json());
    assert.deepEqual(recordFiles, [month + '.txt']);
    const recordResponse = await fetch(url + `/api/records/${recordFiles[0]}`);
    assert.equal(recordResponse.status, 200);
    assert.equal(await recordResponse.text(), summary);
    const csv = await fetch(url + '/api/export.csv').then(r => r.text());
    assert.match(csv, /Poliol Cargado Kg/);
    assert.match(csv, /Tara Kg/);
    assert.match(csv, /MAT-AGUA/);
    const monthlyCsv = await fetch(url + `/api/records/${recordFiles[0].replace('.txt', '.csv')}?download=1`);
    assert.equal(monthlyCsv.status, 404);
    const formattedExcel = await fetch(url + `/api/records/${recordFiles[0].replace('.txt', '.xls')}?download=1`);
    assert.equal(formattedExcel.status, 200);
    const formattedText = await formattedExcel.text();
    assert.match(formattedText, /<th>Formulacion<\/th>/);
    assert.match(formattedText, /table\{border-collapse:collapse;border:3px solid #000\}/);
  } finally {
    if (child) { child.kill(); await once(child, 'exit'); }
    await rm(dir, { recursive: true, force: true });
  }
});
