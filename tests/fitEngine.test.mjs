import test from 'node:test';
import assert from 'node:assert/strict';

import { calculateProductFit, validateRequiredMeasurements } from '../src/engine/fitEngine.js';
import { DEMO_USER_PROFILE, EMPTY_USER_PROFILE } from '../src/engine/types.js';
import { LUXURY_PRODUCTS } from '../src/data/products.js';
import { parseSpokenMeasurement } from '../src/services/voiceMeasurementService.js';
import voiceGateway from '../netlify/functions/voice.js';

test('calculateProductFit rejects empty guest profile with missing dimensions', () => {
  const blazer = LUXURY_PRODUCTS[0];
  const res = calculateProductFit({ customerProfile: EMPTY_USER_PROFILE, product: blazer });
  assert.equal(res.status, 'insufficient_data');
  assert.deepEqual(res.missing_dimensions, ['chest_cm', 'shoulder_cm', 'arm_length_cm']);
});

test('calculateProductFit uses arm_length_cm consistently with validateRequiredMeasurements', () => {
  const shirt = LUXURY_PRODUCTS[1];
  const profile = {
    ...DEMO_USER_PROFILE,
    measurements: {
      ...DEMO_USER_PROFILE.measurements,
      arm_length_cm: 66,
      sleeve_length_cm: 60
    }
  };
  const validation = validateRequiredMeasurements(profile.measurements, ['arm_length_cm']);
  assert.equal(validation.isValid, true);

  const fit = calculateProductFit({ customerProfile: profile, product: shirt });
  assert.equal(fit.status, 'success');
  assert.equal(fit.dimension_analysis.sleeve.body_val, 66);
});

test('parseSpokenMeasurement handles spoken decimals and inch auto-detection', () => {
  const decimal = parseSpokenMeasurement('my chest is ninety eight point five', 'chest_cm');
  assert.equal(decimal.success, true);
  assert.equal(decimal.value_cm, 98.5);
  assert.equal(typeof decimal.value_cm, 'number');

  const inches = parseSpokenMeasurement('waist is thirty two', 'waist_cm');
  assert.equal(inches.success, true);
  assert.equal(inches.unitSpoken, 'inches');
  assert.equal(inches.value_cm, 81.3);

  const yesWithSpokenNum = parseSpokenMeasurement('yes ninety eight', 'chest_cm');
  assert.equal(yesWithSpokenNum.intent, 'measurement');
  assert.equal(yesWithSpokenNum.value_cm, 98);
});

test('Netlify voice extract endpoint preserves decimals and splits comma-separated clauses', async () => {
  const req = new Request('https://example.com/api/voice/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      transcript: 'My chest is 98.5 cm, and my waist is 82.5 cm.',
      default_dimension: 'chest_cm'
    })
  });
  const res = await voiceGateway(req, {});
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.measurements.length, 2);
  assert.equal(data.measurements[0].dimensionKey, 'chest_cm');
  assert.equal(data.measurements[0].value_cm, 98.5);
  assert.equal(data.measurements[1].dimensionKey, 'waist_cm');
  assert.equal(data.measurements[1].value_cm, 82.5);
});
