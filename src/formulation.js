// Recetas ilustrativas: reemplazar por valores aprobados en planta.
export let products = [
  { code: 'SAP-001', name: 'PU demostración A', referencePolyolKg: 190, formula: [
    { material: 'MAT-AGUA', name: 'Agua', referenceKg: 2.5, tolerancePct: 2 },
    { material: 'MAT-ADITIVO', name: 'Aditivo A', referenceKg: 0.5, tolerancePct: 4 }
  ] },
  { code: 'SAP-002', name: 'PU demostración B', referencePolyolKg: 190, formula: [
    { material: 'MAT-AGUA', name: 'Agua', referenceKg: 1.5, tolerancePct: 2 },
    { material: 'MAT-ADITIVO', name: 'Aditivo B', referenceKg: 0.5, tolerancePct: 3 }
  ] }
];
export function setProducts(next) {
  products = structuredClone(next);
}
const check = (ok, message) => { if (!ok) throw new Error(message); };
function toleranceBounds(step) {
  const tolerance = step.toleranceMode === 'ABSOLUTE'
    ? Number(step.toleranceKg || 0)
    : Number(step.targetKg) * Number(step.tolerancePct || 0) / 100;
  return { minKg: step.toleranceDirection === 'UP_ONLY' ? Number(step.targetKg) : Number(step.targetKg) - tolerance, maxKg: Number(step.targetKg) + tolerance };
}
export function createSession(input, id) {
  const recipe = products.find(p => p.code === input.productCode && p.active !== false);
  check(recipe, 'Fórmula inexistente.');
  check(typeof input.polyolKg === 'number' && Number.isFinite(input.polyolKg) && input.polyolKg > 0 && input.polyolKg <= 1000000, 'Ingresá los kg reales de poliol.');
  return { id: `FORM-${String(id).padStart(5, '0')}`, productCode: recipe.code, productName: recipe.name, formulaVersion: recipe.version ?? 1,
    recipe: structuredClone(recipe), operator: String(input.operator || 'Operador demo'), status: 'INICIADA',
    startedAt: new Date().toISOString(), polyolKg: input.polyolKg,
    validations: [],
    simulatedWeightKg: 0, zeroOffsetKg: 0, needsTare: true, scaleStable: true,
    scaleReceivedAt: new Date().toISOString(), scaleSource: 'SIMULATED', selectedStepIndex: null, entries: [], tares: [], instructionConfirmations: [], audit: [] };
}
export function view(s) {
  const entries = s.entries.filter(e => !e.voidedAt);
  const steps = s.recipe.formula.map((item, stepIndex) => ({ ...item, stepIndex, targetKg: s.polyolKg * item.referenceKg / s.recipe.referencePolyolKg }));
  const completedSteps = new Set(entries.map(entry => entry.stepIndex));
  const currentStep = Number.isInteger(s.selectedStepIndex)
    ? steps.find(step => step.stepIndex === s.selectedStepIndex && !completedSteps.has(step.stepIndex)) || null
    : null;
  const instructionConfirmed = !currentStep?.instruction || (s.instructionConfirmations || []).some(item => item.stepIndex === currentStep.stepIndex && item.material === currentStep.material);
  const rawNetWeightKg = s.simulatedWeightKg - s.zeroOffsetKg;
  const currentWeightKg = Math.max(0, rawNetWeightKg);
  const scaleSource = s.scaleSource || 'SIMULATED';
  const scaleStable = scaleSource !== 'USB' || s.scaleStable === true;
  const scaleAgeMs = s.scaleReceivedAt ? Date.now() - Date.parse(s.scaleReceivedAt) : Infinity;
  const scaleRecent = scaleSource !== 'USB' || scaleAgeMs <= 2000;
  let signal = 'COMPLETO', message = 'Todos los materiales están registrados.';
  let minKg = null, maxKg = null;
  if (currentStep) {
    ({ minKg, maxKg } = toleranceBounds(currentStep));
  }
  // La pantalla muestra los kilos con tres decimales. La validación usa ese
  // mismo valor visible para no rechazar, por ejemplo, 0,093 kg cuando el
  // mínimo real es 0,0931 kg y en pantalla se ve como 0,093 kg.
  const displayedWeightKg = Math.round((currentWeightKg + Number.EPSILON) * 1000) / 1000;
  const displayedMinKg = minKg == null ? null : Math.round((minKg + Number.EPSILON) * 1000) / 1000;
  const displayedMaxKg = maxKg == null ? null : Math.round((maxKg + Number.EPSILON) * 1000) / 1000;
  const negativeReading = scaleSource === 'USB' && rawNetWeightKg < -0.0005;
  if (currentStep && negativeReading) {
    signal = 'AMARILLO';
    message = 'Lectura negativa. Revisá la calibración o la conexión A+ / A-. No se puede registrar.';
  } else if (currentStep && s.needsTare) {
    signal = 'AMARILLO';
    message = 'Retirá el recipiente anterior, colocá el siguiente recipiente vacío y pulsá Tarar recipiente.';
  } else if (currentStep) {
    const epsilon = Number.EPSILON * Math.max(1, Math.abs(s.simulatedWeightKg), Math.abs(maxKg)) * 8;
    signal = displayedWeightKg > displayedMaxKg + epsilon ? 'ROJO' : displayedWeightKg < displayedMinKg - epsilon || displayedWeightKg <= 0 ? 'AMARILLO' : 'VERDE';
    message = signal === 'ROJO' ? 'Exceso de peso. Retirá material o reiniciá este aditivo.' : signal === 'AMARILLO' ? 'Falta material para alcanzar la tolerancia.' : 'Peso dentro de tolerancia. Podés confirmar.';
  }
  if (currentStep && !s.needsTare && signal === 'VERDE' && (!scaleStable || !scaleRecent)) {
    signal = 'AMARILLO';
    message = !scaleStable ? 'Esperando una lectura estable. No retires el material.' : 'Lectura vieja. Esperando datos actuales de la balanza.';
  }
  return { ...s, currentWeightKg, displayedWeightKg, rawNetWeightKg, negativeReading, steps, currentStep, instructionConfirmed, minKg, maxKg, signal, message,
    scaleStable, scaleRecent, scaleAgeMs,
    canRecord: s.status === 'INICIADA' && !!currentStep && !s.needsTare && !negativeReading && signal === 'VERDE' && scaleStable && scaleRecent,
    canFinish: s.status === 'INICIADA' && completedSteps.size === steps.length, canReset: s.status === 'INICIADA',
    canZero: s.status === 'INICIADA' && !!currentStep };
}
export function action(s, type, input = {}) {
  check(s.status === 'INICIADA', 'La formulación ya está finalizada.');
  const before = view(s), at = new Date().toISOString();
  if (type === 'simulate') {
    check(before.instructionConfirmed, 'Primero confirmá la instrucción del material.');
    check(typeof input.weightKg === 'number' && Number.isFinite(input.weightKg) && input.weightKg >= 0 && input.weightKg <= 1000000, 'Ingresá una lectura válida entre 0 y 1000000 kg.');
    s.simulatedWeightKg = input.weightKg;
    s.scaleStable = true; s.scaleReceivedAt = at; s.scaleSource = 'SIMULATED';
  } else if (type === 'select-material') {
    const stepIndex = Number(input.stepIndex);
    const selected = before.steps.find(step => step.stepIndex === stepIndex);
    check(selected, 'Material inexistente.');
    check(!before.entries.some(entry => !entry.voidedAt && entry.stepIndex === stepIndex), 'Este material ya fue registrado.');
    check(before.needsTare || Math.abs(before.currentWeightKg) <= 0.000001, 'Retirá el material actual antes de cambiar de material.');
    s.selectedStepIndex = stepIndex;
  } else if (type === 'clear-selection') {
    check(before.needsTare || Math.abs(before.currentWeightKg) <= 0.000001, 'Retirá el material actual antes de volver a la selección.');
    s.selectedStepIndex = null;
  } else if (type === 'confirm-instruction') {
    check(before.currentStep?.instruction, 'Este material no tiene una instrucción previa para confirmar.');
    if (!Array.isArray(s.instructionConfirmations)) s.instructionConfirmations = [];
    if (!before.instructionConfirmed) s.instructionConfirmations.push({ stepIndex: before.currentStep.stepIndex, material: before.currentStep.material, confirmedAt: at });
  } else if (type === 'zero') {
    check(before.canZero, 'No hay un material pendiente para tarar.');
    check(before.instructionConfirmed, 'Primero confirmá la instrucción del material.');
    const tareKg = s.simulatedWeightKg;
    s.zeroOffsetKg = tareKg;
    s.needsTare = false;
    if (!Array.isArray(s.tares)) s.tares = [];
    s.tares.push({ id: `T-${s.tares.length + 1}`, tareKg, recordedAt: at, material: before.currentStep?.material || null });
  } else if (type === 'record') {
    check(input.expectedMaterial === before.currentStep?.material, 'El paso cambió. Actualizá la pantalla antes de confirmar.');
    check(before.instructionConfirmed, 'Primero confirmá la instrucción del material.');
    check(before.canRecord, before.currentStep ? 'Peso fuera de tolerancia: no se puede confirmar.' : 'Todos los materiales ya fueron registrados.');
    if (before.scaleSource === 'USB') {
      check(before.scaleStable, 'No se puede confirmar: la lectura todavía no está estable.');
      check(before.scaleRecent, 'No se puede confirmar: la lectura de la balanza quedó vieja.');
    }
    const instructionConfirmation = (s.instructionConfirmations || []).find(item => item.stepIndex === before.currentStep.stepIndex && item.material === before.currentStep.material);
    const tareBeforeKg = s.tares?.at(-1)?.tareKg ?? s.zeroOffsetKg;
    s.entries.push({ id: `P-${s.entries.length + 1}`, material: before.currentStep.material, name: before.currentStep.name, stepIndex: before.currentStep.stepIndex,
      instruction: before.currentStep.instruction || null, instructionConfirmedAt: instructionConfirmation?.confirmedAt || null,
      note: String(input.note || '').trim().slice(0, 240) || null,
      weightKg: before.currentWeightKg, targetKg: before.currentStep.targetKg, tolerancePct: before.currentStep.tolerancePct,
      toleranceMode: before.currentStep.toleranceMode || 'PERCENT', toleranceKg: before.currentStep.toleranceKg || 0,
      toleranceDirection: before.currentStep.toleranceDirection || 'BOTH', minKg: before.minKg, maxKg: before.maxKg,
      recordedAt: at, scaleKg: s.simulatedWeightKg, tareBeforeKg });
    // Cada aditivo vive en un recipiente independiente. Al confirmar,
    // dejamos la balanza lista para que el siguiente empiece desde cero.
    s.simulatedWeightKg = 0;
    s.zeroOffsetKg = 0;
    s.needsTare = true;
    s.selectedStepIndex = null;
    s.scaleStable = true; s.scaleReceivedAt = at; s.scaleSource = 'SIMULATED';
  } else if (type === 'reset') {
    const last = s.entries.filter(e => !e.voidedAt).at(-1);
    if (input.material === before.currentStep?.material && before.currentStep.material !== 'POLIOL') {
      check(Math.abs(before.currentWeightKg) <= 0.000001, 'Retirá el material del aditivo actual hasta volver a 0 kg antes de reiniciarlo.');
    } else {
      check(last && last.material !== 'POLIOL' && input.material === last.material, 'Solo se puede reiniciar el aditivo actual o el último confirmado.');
      check(Math.abs(s.simulatedWeightKg - last.tareBeforeKg) <= 0.000001, 'Retirá el último aditivo y cualquier carga pendiente hasta recuperar la lectura anterior.');
      last.voidedAt = at;
      s.zeroOffsetKg = last.tareBeforeKg;
    }
  } else if (type === 'finish') {
    check(before.canFinish, 'Registrá el poliol y todos los aditivos antes de finalizar.');
    check(Math.abs(before.currentWeightKg) <= 0.000001, 'Hay material sin registrar sobre la balanza.');
    s.status = 'FINALIZADA'; s.finishedAt = at;
  } else throw new Error('Acción inválida.');
  s.audit.push({ action: type, at, input, scaleKg: s.simulatedWeightKg, zeroOffsetKg: s.zeroOffsetKg });
}
