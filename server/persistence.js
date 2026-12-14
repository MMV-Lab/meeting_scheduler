// Storage layer: Upstash/Vercel KV (REST) in production, local JSON files in dev.
//
// Important: a storage *failure* must never look like "nothing stored yet".
// Every function here throws on failure and returns null only when the key
// genuinely does not exist, so callers can never overwrite real data with
// defaults because of a network blip.

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const STATE_KEYS = ['members', 'schedule', 'cancellations'];

function isKVConfigured() {
  return !!(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) ||
         !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

function getKVBase() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return { url: String(url).replace(/\/+$/, ''), token };
}

// Run one Redis command through the REST API. The command goes in the POST
// body (not the URL), so values are not limited by URL length.
async function kvCommand(command, retries = 2) {
  const { url, token } = getKVBase();
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(5000)
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && !data.error) return data.result;
      lastError = new Error(`KV ${command[0]} failed: HTTP ${resp.status} ${data.error || ''}`.trim());
    } catch (error) {
      lastError = error;
    }
    if (attempt < retries) {
      console.log(`[KV] ${command[0]} attempt ${attempt + 1}/${retries + 1} failed (${lastError.message}), retrying...`);
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  console.error(`[KV] ${command[0]} failed after ${retries + 1} attempts:`, lastError.message);
  throw lastError;
}

function filePath(key) {
  return path.join(DATA_DIR, `${key}.json`);
}

function readFileKey(key) {
  const file = filePath(key);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

function writeFileKey(key, value) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(filePath(key), JSON.stringify(value, null, 2));
}

// Load members, schedule and pending cancellations in one round trip.
// Each is null if it has never been stored.
async function loadState() {
  if (isKVConfigured()) {
    const results = await kvCommand(['MGET', ...STATE_KEYS]);
    const state = {};
    STATE_KEYS.forEach((key, i) => {
      state[key] = results && results[i] != null ? JSON.parse(results[i]) : null;
    });
    return state;
  }
  const state = {};
  for (const key of STATE_KEYS) state[key] = readFileKey(key);
  return state;
}

async function saveKey(key, value) {
  if (!STATE_KEYS.includes(key)) throw new Error(`Unknown storage key: ${key}`);
  if (isKVConfigured()) {
    await kvCommand(['SET', key, JSON.stringify(value)]);
    return;
  }
  writeFileKey(key, value);
}

// ---- Short-lived locks (used to stop the weekly cron from double-sending) ----
const localLocks = new Map();

// Returns true if the lock was acquired, false if somebody already holds it.
// Atomic in KV (SET NX), so two overlapping cron invocations cannot both win.
async function acquireLock(key, ttlSeconds) {
  if (isKVConfigured()) {
    const result = await kvCommand(['SET', key, new Date().toISOString(), 'NX', 'EX', String(ttlSeconds)]);
    return result === 'OK';
  }
  const expires = localLocks.get(key);
  if (expires && expires > Date.now()) return false;
  localLocks.set(key, Date.now() + ttlSeconds * 1000);
  return true;
}

async function releaseLock(key) {
  if (isKVConfigured()) {
    await kvCommand(['DEL', key]);
    return;
  }
  localLocks.delete(key);
}

module.exports = { loadState, saveKey, acquireLock, releaseLock, isKVConfigured };
