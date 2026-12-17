import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, view, action } from '../src/formulation.js';
const input = { productCode: 'SAP-001', polyolKg: 190 };
const fresh = () => {
  const session = createSession(input, 1);
  action(session, 'select-material', { stepIndex: 0 });
  return session;
};
const weigh = (s, weightKg) => action(s, 'simulate', { weightKg });
const selectNext = s => {
  if (!view(s).currentStep) {
    const next = view(s).steps.find(step => !view(s).entries.some(entry => !entry.voidedAt && entry.stepIndex === step.stepIndex));
    if (next) action(s, 'select-material', { stepIndex: next.stepIndex });
  }
};
const tare = s => { selectNext(s); return action(s, 'zero'); };
const record = s => { selectNext(s); return action(s, 'record', { expectedMaterial: view(s).currentStep?.material }); };

test('polioI manual, validaciones y proporción sin redondear', () => {
  assert.throws(() => createSession({ ...input, polyolKg: 0 }, 1));
  const s = createSession({ ...input, polyolKg: 142 }, 1);
  action(s, 'select-material', { stepIndex: 0 });
  assert.equal(view(s).currentStep.targetKg, 142 * 2.5 / 190);
  assert.equal(s.isocyanateKg, undefined);
  assert.equal(s.validations.length, 0);
});
test('amarillo y rojo bloquean OK; la tara no bloquea por rango; límites inclusivos', () => {
  const s = fresh();
  assert.equal(view(s).signal, 'AMARILLO'); assert.throws(() => record(s));
  tare(s);
  weigh(s, 9.9); assert.equal(view(s).signal, 'ROJO');
  assert.throws(() => record(s));
  for (const weight of [2.45, 2.55]) { weigh(s, weight); assert.equal(view(s).canRecord, true); }
  weigh(s, 2.449); assert.equal(view(s).signal, 'AMARILLO');
  weigh(s, 2.551); assert.equal(view(s).signal, 'ROJO');
});
test('cada aditivo parte de cero y evita confirmación duplicada', () => {
  const s = fresh(); assert.throws(() => action(s, 'finish')); assert.throws(() => record(s));
  tare(s); weigh(s, 2.5); record(s); assert.equal(view(s).currentWeightKg, 0); assert.equal(view(s).currentStep, null);
  assert.equal(s.needsTare, true); assert.equal(s.tares.length, 1);
  assert.throws(() => action(s, 'record', { expectedMaterial: 'MAT-AGUA' }));
  tare(s); weigh(s, 0.5); record(s); assert.equal(view(s).currentWeightKg, 0); action(s, 'finish');
  assert.equal(s.status, 'FINALIZADA'); assert.throws(() => weigh(s, 4));
});
test('reinicio conserva otros aditivos e historial y requiere retiro físico', () => {
  const s = fresh(); tare(s); weigh(s, 2.5); record(s); tare(s); weigh(s, 0.5);
  assert.throws(() => action(s, 'reset', { material: 'MAT-ADITIVO' }));
  weigh(s, 0); action(s, 'reset', { material: 'MAT-ADITIVO' });
  assert.equal(s.entries.length, 1);
  tare(s); weigh(s, 0.5); record(s);
  action(s, 'reset', { material: 'MAT-ADITIVO' });
  assert.ok(s.entries[1].voidedAt); assert.equal(view(s).currentStep, null);
  tare(s); weigh(s, 0.5); record(s); assert.equal(s.entries.length, 3);
  assert.equal(s.entries[0].voidedAt, undefined);
});
test('rechaza pesos inválidos y carga pendiente al cerrar', () => {
  const s = fresh(); tare(s); for (const weight of [-1, NaN, Infinity, '', null]) assert.throws(() => weigh(s, weight));
  weigh(s, 2.5); record(s); tare(s); weigh(s, 0.5); record(s); weigh(s, 0.1);
  assert.throws(() => action(s, 'finish'));
});

test('requiere confirmar la instrucción previa y registra su hora', () => {
  const s = fresh();
  s.recipe.formula[0].instruction = 'Agregar agua';
  assert.equal(view(s).instructionConfirmed, false);
  assert.throws(() => weigh(s, 2.5));
  action(s, 'confirm-instruction');
  assert.equal(view(s).instructionConfirmed, true);
  assert.ok(s.instructionConfirmations[0].confirmedAt);
  tare(s); weigh(s, 2.5); record(s);
  assert.equal(s.entries[0].instruction, 'Agregar agua');
  assert.equal(s.entries[0].instructionConfirmedAt, s.instructionConfirmations[0].confirmedAt);
});
test('admite tolerancia absoluta y solo hacia arriba', () => {
  const s = fresh();
  Object.assign(s.recipe.formula[0], { toleranceMode: 'ABSOLUTE', toleranceKg: 0.1, toleranceDirection: 'UP_ONLY' });
  tare(s);
  weigh(s, 2.499); assert.equal(view(s).signal, 'AMARILLO');
  weigh(s, 2.5); assert.equal(view(s).signal, 'VERDE');
  weigh(s, 2.6); assert.equal(view(s).signal, 'VERDE');
  weigh(s, 2.601); assert.equal(view(s).signal, 'ROJO');
});
test('permite seleccionar materiales fuera de orden desde la botonera', () => {
  const s = fresh();
  action(s, 'select-material', { stepIndex: 1 });
  assert.equal(view(s).currentStep.material, 'MAT-ADITIVO');
  tare(s); weigh(s, 0.5); record(s);
  assert.equal(s.entries[0].stepIndex, 1);
  assert.equal(view(s).currentStep, null);
  action(s, 'select-material', { stepIndex: 0 });
  tare(s); weigh(s, 2.5); record(s); action(s, 'finish');
  assert.equal(s.status, 'FINALIZADA');
});
