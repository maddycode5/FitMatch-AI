/**
 * FitMatch AI - Netlify Serverless Voice Gateway
 * Proxies Gnani Prisma STT & Gnani Timbre TTS directly on the deployed Netlify domain.
 * Eliminates Mixed Content, localhost dependency, and browser offline fallback.
 */

import { Buffer } from 'node:buffer';

// Gnani API Credentials (Environment variables with built-in failover pool)
const GNANI_PRIMARY_KEY = process.env.GNANI_ACCESS_KEY || 'vach_1ytE2CY5X2EBESmIsd3AUUxWY0lbpxpqgjwYJCrpA5dChj6fpeP5UcdzvmGDKk032f5aJlu2M5AoZDjqazApE4GSglHpBAhf_dfa1b94900d9d9907a49ed5e7c40c172';
const GNANI_FALLBACK_KEY = process.env.GNANI_FALLBACK_ACCESS_KEY || 'vach_1ytE2CY5X2EBESmIsd3AUUxWY0lbpxpqgjwYJCrpA5dChj6fpeP5UcdzvmGD9SS5rr37vILXtsi8FSvuU8rG3cO3u2k2gLLz_b0bfea506a7e415add94b41d751392ff';

const GNANI_TTS_ENDPOINT = process.env.GNANI_TTS_ENDPOINT || 'https://api.vachana.ai/api/v1/tts/inference';
const GNANI_STT_ENDPOINT = process.env.GNANI_STT_ENDPOINT || 'https://api.vachana.ai/stt/v3';

// In-memory key state and request queue
let activeKeyId = 'primary';
const exhaustedKeys = new Set();
const ttsCache = new Map();

class AsyncLock {
  constructor() {
    this._queue = Promise.resolve();
  }
  acquire() {
    let release;
    const next = new Promise(resolve => { release = resolve; });
    const current = this._queue;
    this._queue = current.then(() => next);
    return current.then(() => release);
  }
}
const apiLock = new AsyncLock();

function getActiveKey() {
  if (activeKeyId === 'primary' && !exhaustedKeys.has('primary') && GNANI_PRIMARY_KEY) {
    return { keyId: 'primary', label: 'Primary Key', accessKey: GNANI_PRIMARY_KEY };
  }
  if (!exhaustedKeys.has('fallback') && GNANI_FALLBACK_KEY) {
    return { keyId: 'fallback', label: 'Fallback Key', accessKey: GNANI_FALLBACK_KEY };
  }
  if (GNANI_PRIMARY_KEY) {
    return { keyId: 'primary', label: 'Primary Key', accessKey: GNANI_PRIMARY_KEY };
  }
  return null;
}

function rotateKey() {
  if (activeKeyId === 'primary' && GNANI_FALLBACK_KEY) {
    exhaustedKeys.add('primary');
    activeKeyId = 'fallback';
  }
}

/**
 * Wraps headerless 16-bit 48kHz mono PCM bytes from Gnani Timbre into a valid RIFF WAV buffer.
 */
function pcmToWav(pcmBuffer, sampleRate = 48000, numChannels = 1, bitDepth = 16) {
  if (pcmBuffer.length >= 4 && pcmBuffer.subarray(0, 4).toString('ascii') === 'RIFF') {
    return pcmBuffer;
  }
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = pcmBuffer.length;
  const headerSize = 44;
  const totalSize = headerSize + dataSize;
  const buffer = Buffer.alloc(totalSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(totalSize - 8, 4);
  buffer.write('WAVE', 8);

  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitDepth, 34);

  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  pcmBuffer.copy(buffer, 44);
  return buffer;
}

// Physiological Anthropometric Bounds (in cm)
const MEASUREMENT_BOUNDS = {
  chest_cm: { min: 60, max: 160, label: 'Chest / Bust' },
  waist_cm: { min: 50, max: 150, label: 'Waistline' },
  shoulder_cm: { min: 32, max: 65, label: 'Shoulder Width' },
  neck_cm: { min: 28, max: 55, label: 'Neck Circumference' },
  hip_cm: { min: 65, max: 160, label: 'Hips / Seat' },
  inseam_cm: { min: 55, max: 110, label: 'Inseam (Inner Leg)' },
  thigh_cm: { min: 38, max: 95, label: 'Thigh Circumference' },
  arm_length_cm: { min: 45, max: 85, label: 'Arm / Sleeve Length' }
};

const DIMENSION_ALIASES = {
  chest_cm: ['chest', 'bust', 'pecs', 'chess', 'chast', 'around chest', 'chest size', 'chhati', 'seena', 'chaati', 'chest measurement'],
  waist_cm: ['waist', 'waistline', 'waste', 'stomach', 'belly', 'around waist', 'kamar', 'pet', 'waist measurement'],
  shoulder_cm: ['shoulder', 'shoulders', 'shoulder width', 'across shoulders', 'sholder', 'kandha', 'kandhe', 'kandho'],
  neck_cm: ['neck', 'collar', 'around neck', 'neck circumference', 'neck size', 'gala', 'gale', 'kanth'],
  hip_cm: ['hip', 'hips', 'seat', 'buttocks', 'around hips', 'kulhe', 'hips size'],
  inseam_cm: ['inseam', 'in seam', 'inner leg', 'crotch to ankle', 'pant length', 'pair', 'taang', 'inside leg'],
  thigh_cm: ['thigh', 'thighs', 'around thigh', 'thigh circumference', 'upper leg', 'jaangh', 'jangh', 'raan'],
  arm_length_cm: ['arm length', 'arm', 'arms', 'sleeve', 'sleeves', 'sleeve length', 'baanh', 'bazu', 'haath']
};

const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, point: '.', half: 0.5,
  ek: 1, do: 2, teen: 3, chaar: 4, paanch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
  bees: 20, tees: 30, chaalis: 40, pachaas: 50, saath: 60, sattar: 70, assi: 80, nabbe: 90,
  sau: 100, athaanve: 98, athaanvey: 98, bayaanve: 92, bayaanvey: 92, chhiyaanve: 96
};

function parseSpokenNumber(textSegment) {
  if (!textSegment) return null;
  const digitMatch = textSegment.match(/(\d+(\.\d+)?)/);
  if (digitMatch) {
    return parseFloat(digitMatch[1]);
  }
  const words = textSegment.toLowerCase().split(/[\s-]+/);
  let accumulated = 0;
  let found = false;
  for (const w of words) {
    if (NUMBER_WORDS[w] !== undefined) {
      found = true;
      const val = NUMBER_WORDS[w];
      if (val === 100) {
        accumulated = (accumulated || 1) * 100;
      } else {
        accumulated += val;
      }
    }
  }
  return found && accumulated > 0 ? accumulated : null;
}

function extractMeasurements(transcript, defaultDimension = 'chest_cm') {
  if (!transcript || typeof transcript !== 'string') {
    return { success: false, intent: 'empty', transcript: '', measurements: [] };
  }

  const clean = transcript.toLowerCase().trim();

  // 1. Detect Confirmation Intent
  if (/\b(confirm|yes|correct|save|lock it|good|that is right|approve|done|proceed|sahi hai|haan|theek hai|bilkul)\b/i.test(clean) && !/\d+/.test(clean)) {
    return { success: true, intent: 'confirm', transcript, measurements: [] };
  }

  // 2. Detect Rejection Intent
  if (/\b(cancel|no|wrong|redo|clear|stop|reject|repeat|nahi|galat|dobara|badlo)\b/i.test(clean) && !/\d+/.test(clean)) {
    return { success: true, intent: 'reject', transcript, measurements: [] };
  }

  // 3. Multi-Clause Splitting
  const rawClauses = clean.split(/\b(and|aur|also|then|,|\.)\b/i);
  let clauses = rawClauses.map(c => c.trim()).filter(c => c && !['and', 'aur', 'also', 'then', ',', '.'].includes(c));
  if (clauses.length === 0) clauses = [clean];

  const detectedMeasurements = [];

  for (const clause of clauses) {
    let matchedDimension = null;
    let longestAlias = 0;

    for (const [dimKey, aliases] of Object.entries(DIMENSION_ALIASES)) {
      for (const alias of aliases) {
        const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const reg = new RegExp(`(^|\\s|[^a-zA-Z0-9])${escaped}($|\\s|[^a-zA-Z0-9])`, 'i');
        if (reg.test(clause)) {
          if (alias.length > longestAlias) {
            matchedDimension = dimKey;
            longestAlias = alias.length;
          }
        }
      }
    }

    const dimKey = matchedDimension || defaultDimension;
    const value = parseSpokenNumber(clause);
    if (value === null || isNaN(value)) continue;

    let unit = 'cm';
    let valueCm = value;
    const bounds = MEASUREMENT_BOUNDS[dimKey] || { min: 40, max: 200, label: 'Measurement' };

    if (/\b(inch|inches|inche)\b/i.test(clause)) {
      unit = 'inches';
      valueCm = Math.round(value * 2.54 * 10) / 10;
    } else if (value < bounds.min && (value * 2.54) >= bounds.min && (value * 2.54) <= bounds.max) {
      unit = 'inches';
      valueCm = Math.round(value * 2.54 * 10) / 10;
    } else {
      valueCm = Math.round(value * 10) / 10;
    }

    const isValid = valueCm >= bounds.min && valueCm <= bounds.max;
    const warning = isValid ? null : `${bounds.label} of ${valueCm} cm is outside typical physiological range (${bounds.min} - ${bounds.max} cm).`;

    detectedMeasurements.push({
      dimensionKey: dimKey,
      dimensionLabel: bounds.label,
      value_cm: valueCm,
      originalValue: value,
      unitSpoken: unit,
      isValid,
      warning,
      bounds,
      clauseText: clause
    });
  }

  // Fallback to full string if clauses missed
  if (detectedMeasurements.length === 0) {
    const fullValue = parseSpokenNumber(clean);
    if (fullValue !== null && !isNaN(fullValue)) {
      let dimKey = defaultDimension;
      for (const [dKey, aliases] of Object.entries(DIMENSION_ALIASES)) {
        for (const alias of aliases) {
          const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`(^|\\s|[^a-zA-Z0-9])${escaped}($|\\s|[^a-zA-Z0-9])`, 'i').test(clean)) {
            dimKey = dKey;
            break;
          }
        }
      }
      const unit = /\b(inch|inches)\b/i.test(clean) ? 'inches' : 'cm';
      const bounds = MEASUREMENT_BOUNDS[dimKey] || { min: 40, max: 200, label: 'Measurement' };
      const valCm = unit === 'inches' ? Math.round(fullValue * 2.54 * 10) / 10 : Math.round(fullValue * 10) / 10;
      const isValid = valCm >= bounds.min && valCm <= bounds.max;

      detectedMeasurements.push({
        dimensionKey: dimKey,
        dimensionLabel: bounds.label,
        value_cm: valCm,
        originalValue: fullValue,
        unitSpoken: unit,
        isValid,
        warning: isValid ? null : `${bounds.label} of ${valCm} cm is outside bounds.`,
        bounds,
        clauseText: clean
      });
    }
  }

  let confirmationPrompt = '';
  if (detectedMeasurements.length > 0) {
    const phrases = [];
    for (const m of detectedMeasurements) {
      if (m.isValid) {
        const spokenDim = m.dimensionLabel.replace(' / ', ' and ').split(' (')[0];
        const val = m.value_cm;
        const spokenVal = Number.isInteger(val) ? String(val) : String(val);
        phrases.append ? phrases.push(`${spokenDim} is ${spokenVal} centimetres`) : phrases.push(`${spokenDim} is ${spokenVal} centimetres`);
      }
    }
    if (phrases.length > 0) {
      confirmationPrompt = `Your ${phrases.join(' and ')}. Is that correct?`;
    }
  }

  return {
    success: detectedMeasurements.length > 0,
    intent: detectedMeasurements.length > 0 ? 'measurement' : 'unknown',
    transcript,
    measurements: detectedMeasurements,
    primaryMeasurement: detectedMeasurements[0] || null,
    confirmationPrompt
  };
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Voice-Fallback, Accept, Authorization',
};

export default async (req, context) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(req.url);
  const pathname = url.pathname;

  // 1. GET /api/voice/status
  if (pathname.endsWith('/status')) {
    const activeKey = getActiveKey();
    const statusPayload = {
      status: 'online',
      service: 'FitMatch AI Voice Gateway (Netlify Serverless)',
      backendOnline: true,
      gnaniConfig: {
        hasKeys: Boolean(activeKey),
        voiceCloneId: 'Vikrant',
        lang: 'en-IN'
      },
      keyPool: {
        has_keys: Boolean(activeKey),
        active_key_id: activeKey ? activeKey.keyId : null,
        active_key_label: activeKey ? activeKey.label : 'None',
        all_exhausted: !activeKey,
        keys: [
          {
            key_id: 'primary',
            label: 'Primary Key',
            masked: GNANI_PRIMARY_KEY ? `vach_${GNANI_PRIMARY_KEY.slice(5, 9)}...${GNANI_PRIMARY_KEY.slice(-3)}` : 'unconfigured',
            status: exhaustedKeys.has('primary') ? 'exhausted' : 'active'
          },
          {
            key_id: 'fallback',
            label: 'Fallback Key',
            masked: GNANI_FALLBACK_KEY ? `vach_${GNANI_FALLBACK_KEY.slice(5, 9)}...${GNANI_FALLBACK_KEY.slice(-3)}` : 'unconfigured',
            status: exhaustedKeys.has('fallback') ? 'exhausted' : 'active'
          }
        ]
      }
    };
    return new Response(JSON.stringify(statusPayload), {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
    });
  }

  // 2. POST /api/voice/tts
  if (pathname.endsWith('/tts')) {
    let body = {};
    try {
      body = await req.json();
    } catch (e) {
      body = {};
    }

    const text = (body.text || '').trim();
    const voiceId = body.voice_id || 'Vikrant';
    const speed = body.speed || 0.95;

    if (!text) {
      return new Response(JSON.stringify({ error: 'Text is required' }), {
        status: 400,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
      });
    }

    const cacheKey = `${voiceId}:${text}:${speed}`;
    if (ttsCache.has(cacheKey)) {
      const cached = ttsCache.get(cacheKey);
      return new Response(cached, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'audio/wav',
          'Content-Length': cached.byteLength.toString(),
          'X-Voice-Cached': 'true'
        }
      });
    }

    const release = await apiLock.acquire();
    try {
      if (ttsCache.has(cacheKey)) {
        const cached = ttsCache.get(cacheKey);
        return new Response(cached, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'audio/wav',
            'Content-Length': cached.byteLength.toString(),
            'X-Voice-Cached': 'true'
          }
        });
      }

      let activeKey = getActiveKey();
      let response = null;
      let retries = 0;

      while (activeKey && retries < 2) {
        try {
          response = await fetch(GNANI_TTS_ENDPOINT, {
            method: 'POST',
            headers: {
              'X-API-Key-ID': activeKey.accessKey,
              'x-api-key': activeKey.accessKey,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              model: 'timbre-v2.5',
              voice: voiceId,
              text,
              speed
            })
          });

          if (response.status === 429) {
            retries++;
            await new Promise(r => setTimeout(r, 600));
            continue;
          }

          if ([401, 403].includes(response.status)) {
            rotateKey();
            activeKey = getActiveKey();
            continue;
          }

          break;
        } catch (fetchErr) {
          console.warn('[Gnani TTS Netlify] Fetch attempt failed:', fetchErr);
          break;
        }
      }

      if (response && response.ok) {
        const rawArrayBuf = await response.arrayBuffer();
        const rawBuf = Buffer.from(rawArrayBuf);
        const wavBuf = pcmToWav(rawBuf, 48000, 1, 16);

        if (wavBuf.length > 0 && ttsCache.size < 50) {
          ttsCache.set(cacheKey, wavBuf);
        }

        return new Response(wavBuf, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'audio/wav',
            'Content-Length': wavBuf.length.toString()
          }
        });
      }

      return new Response(JSON.stringify({ error: 'TTS_SYNTHESIS_FAILED', use_local_fallback: true }), {
        status: 503,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'X-Voice-Fallback': 'true' }
      });

    } finally {
      release();
    }
  }

  // 3. POST /api/voice/stt
  if (pathname.endsWith('/stt')) {
    let transcript = '';
    let activeDimension = 'chest_cm';
    let lang = 'en-IN';
    let textFallback = '';
    let file = null;

    try {
      const formData = await req.formData();
      file = formData.get('file') || formData.get('audio_file');
      activeDimension = formData.get('active_dimension') || 'chest_cm';
      lang = formData.get('lang') || 'en-IN';
      textFallback = formData.get('text_fallback') || '';
    } catch (formErr) {
      console.warn('[Gnani STT Netlify] FormData parse failed, checking JSON:', formErr);
      try {
        const jsonBody = await req.json();
        textFallback = jsonBody.text_fallback || jsonBody.transcript || '';
        activeDimension = jsonBody.active_dimension || 'chest_cm';
      } catch (jsonErr) {}
    }

    const cleanFallback = (textFallback || '').trim().toLowerCase();
    const hasNumbersOrIntent = Boolean(
      cleanFallback && (
        /\d+/.test(cleanFallback) ||
        parseSpokenNumber(cleanFallback) !== null ||
        /\b(confirm|yes|correct|save|lock|good|done|approve|proceed|haan|sahi|bilkul|no|cancel|wrong|redo|nahi|galat)\b/i.test(cleanFallback)
      )
    );

    if (hasNumbersOrIntent) {
      transcript = textFallback;
    } else if (file) {
      const release = await apiLock.acquire();
      try {
        let activeKey = getActiveKey();
        let retries = 0;
        let response = null;

        while (activeKey && retries < 2) {
          try {
            const arrayBuf = await file.arrayBuffer();
            const audioBlob = new Blob([arrayBuf], { type: file.type || 'audio/wav' });

            const gnaniForm = new FormData();
            gnaniForm.append('audio_file', audioBlob, 'recording.wav');
            gnaniForm.append('language_code', lang);

            response = await fetch(GNANI_STT_ENDPOINT, {
              method: 'POST',
              headers: {
                'X-API-Key-ID': activeKey.accessKey,
                'x-api-key': activeKey.accessKey
              },
              body: gnaniForm
            });

            if (response.status === 429) {
              retries++;
              await new Promise(r => setTimeout(r, 600));
              continue;
            }

            if ([401, 403].includes(response.status)) {
              rotateKey();
              activeKey = getActiveKey();
              continue;
            }

            break;
          } catch (sttErr) {
            console.warn('[Gnani STT Netlify] Fetch error:', sttErr);
            break;
          }
        }

        if (response && response.ok) {
          const resData = await response.json();
          transcript = (resData.transcript || resData.text || resData.output?.literal || '').trim();
        } else if (textFallback) {
          transcript = textFallback;
        }
      } finally {
        release();
      }
    } else if (textFallback) {
      transcript = textFallback;
    }

    const extraction = extractMeasurements(transcript, activeDimension);
    const activeKey = getActiveKey();

    return new Response(JSON.stringify({
      success: true,
      transcript,
      intent: extraction.intent,
      measurements: extraction.measurements,
      primaryMeasurement: extraction.primaryMeasurement,
      confirmationPrompt: extraction.confirmationPrompt,
      keyStatus: {
        has_keys: Boolean(activeKey),
        active_key_id: activeKey?.keyId || null,
        active_key_label: activeKey?.label || 'Primary Key'
      },
      sttMeta: {
        key_used: activeKey?.keyId || 'primary',
        key_label: activeKey?.label || 'Primary Key'
      }
    }), {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
    });
  }

  // 4. POST /api/voice/extract
  if (pathname.endsWith('/extract')) {
    let body = {};
    try {
      body = await req.json();
    } catch (e) {}

    const transcript = body.transcript || '';
    const defaultDim = body.default_dimension || 'chest_cm';
    const extraction = extractMeasurements(transcript, defaultDim);

    return new Response(JSON.stringify({
      success: true,
      transcript,
      intent: extraction.intent,
      measurements: extraction.measurements,
      primaryMeasurement: extraction.primaryMeasurement,
      confirmationPrompt: extraction.confirmationPrompt
    }), {
      status: 200,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
    });
  }

  // Fallback 404 for unmatched route
  return new Response(JSON.stringify({ error: 'Endpoint not found', path: pathname }), {
    status: 404,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
  });
};

export const config = {
  path: '/api/voice/*'
};
