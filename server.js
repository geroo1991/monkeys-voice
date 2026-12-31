'use strict';

const http = require('node:http');
const https = require('node:https');
const http2 = require('node:http2');
const fs = require('node:fs');
const path = require('node:path');
const { decodeTelemetryResponse, decodeTriggerableActionsResponse } = require('./proto-decoder');
let DiscordMusicController = null;
try { ({ DiscordMusicController } = require('./discord-music')); } catch (_) {}
let UexMarketService = null;
try { ({ UexMarketService } = require('./uex-market')); } catch (_) {}
let ScEncyclopediaService = null;
try { ({ ScEncyclopediaService } = require('./sc-encyclopedia')); } catch (_) {}
let KeySender = null;
let parseHotkeySpec = (s) => ({ spec: String(s || 'F9').toUpperCase(), vk: 0, modMask: 0, label: String(s || 'F9').toUpperCase() });
try {
  const ksMod = require('./key-sender');
  KeySender = ksMod.KeySender;
  if (typeof ksMod.parseHotkeySpec === 'function') parseHotkeySpec = ksMod.parseHotkeySpec;
} catch (_) {}

function encodeVarint(num) {
  const out = [];
  let n = num >>> 0;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return Buffer.from(out);
}

function triggerGameAction(actionName, holdMs) {
  return new Promise((resolve) => {
    if (!config.passphrase) return resolve({ ok: false, status: 'NO_PASSPHRASE', message: 'Falta clave de telemetría' });
    const actBuf = Buffer.from(String(actionName), 'utf8');
    const parts = [Buffer.from([0x0a]), encodeVarint(actBuf.length), actBuf];
    if (holdMs && Number(holdMs) > 0) {
      parts.push(Buffer.from([0x10]), encodeVarint(Math.min(10000, Number(holdMs))));
    }
    const payload = Buffer.concat(parts);
    const frame = Buffer.alloc(5 + payload.length);
    frame[0] = 0;
    frame.writeUInt32BE(payload.length, 1);
    payload.copy(frame, 5);

    let tempSession = false;
    let sess = h2Session;
    if (!sess || sess.closed || sess.destroyed) {
      try {
        sess = http2.connect(`http://${config.host}:${config.port}`);
        tempSession = true;
      } catch (e) {
        return resolve({ ok: false, status: 'UNAVAILABLE', message: 'Star Citizen no conectado' });
      }
    }

    let settled = false;
    const done = (resObj) => {
      if (settled) return;
      settled = true;
      if (tempSession) { try { sess.close(); } catch (_) {} }
      resolve(resObj);
    };

    if (tempSession) {
      sess.on('error', () => done({ ok: false, status: 'UNAVAILABLE', message: 'Star Citizen no responde en 2942' }));
    }

    let req;
    try {
      req = sess.request({
        ':method': 'POST',
        ':path': '/sc.game.telemetry.v1.GameTelemetryService/TriggerGameAction',
        'content-type': 'application/grpc',
        'te': 'trailers',
        'authorization': `Bearer ${config.passphrase}`
      });
    } catch (e) {
      return done({ ok: false, status: 'ERROR', message: e.message });
    }

    const chunks = [];
    let gStatus = '0';
    req.on('response', (h) => { if (h['grpc-status']) gStatus = h['grpc-status']; });
    req.on('trailers', (t) => { if (t['grpc-status']) gStatus = t['grpc-status']; });
    req.on('data', (c) => chunks.push(c));
    req.on('error', () => done({ ok: false, status: 'UNAVAILABLE', message: 'Error de conexión con Star Citizen' }));
    req.on('end', () => {
      if (gStatus !== '0') return done({ ok: false, status: 'GRPC_' + gStatus, message: 'Error gRPC ' + gStatus });
      const b = Buffer.concat(chunks);
      let code = 0;
      if (b.length >= 7 && b[5] === 0x08) code = b[6];
      const names = ['UNSPECIFIED', 'OK', 'UNKNOWN_ACTION', 'MAP_INACTIVE', 'RATE_LIMITED', 'FAILED', 'HOLD_NOT_ALLOWED', 'FILTERED'];
      done({ ok: code === 1, code, status: names[code] || String(code) });
    });
    req.end(frame);
    setTimeout(() => done({ ok: false, status: 'TIMEOUT', message: 'Tiempo agotado' }), 3000);
  });
}

const APP_DIR = __dirname;
const CONFIG_PATH = path.join(APP_DIR, 'config.json');
const HTML_PATH = path.join(APP_DIR, 'index.html');
const VOICE_HTML_PATH = path.join(APP_DIR, 'monkeys-voice.html');
const ICON_PATH = path.join(APP_DIR, 'monkeys-voice.ico');
const BG_PATH = path.join(APP_DIR, 'monkeys-bg.jpg');
const ACTIONS_CACHE_PATH = path.join(APP_DIR, 'actions-cache.json');
const HTTP_PORT = 2945;

let liveActions = new Set();
let liveHoldableActions = new Set(['v_invoke_ping', 'v_scanning_trigger_scan', 'v_ifcs_speed_limiter_up', 'v_ifcs_speed_limiter_down']);
let actionsSyncInfo = { count: 0, updatedAt: null, source: 'cache' };
try {
  if (fs.existsSync(ACTIONS_CACHE_PATH)) {
    const cached = JSON.parse(fs.readFileSync(ACTIONS_CACHE_PATH, 'utf8'));
    if (Array.isArray(cached.actions)) {
      liveActions = new Set(cached.actions);
      if (Array.isArray(cached.holdable)) liveHoldableActions = new Set(cached.holdable);
      actionsSyncInfo = { count: liveActions.size, updatedAt: cached.updatedAt || null, source: 'cache' };
    }
  }
} catch (_) {}

function syncLiveActionsFromGame() {
  if (!config.passphrase || !h2Session || h2Session.closed || h2Session.destroyed) return;
  try {
    const req = h2Session.request({
      ':method': 'POST',
      ':path': '/sc.game.telemetry.v1.GameTelemetryService/ListTriggerableActions',
      'content-type': 'application/grpc',
      'te': 'trailers',
      'authorization': `Bearer ${config.passphrase}`
    });
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('error', () => {});
    req.on('end', () => {
      const b = Buffer.concat(chunks);
      if (b.length <= 5) return;
      let found = [];
      let holdable = [];
      try {
        const msgLen = b.readUInt32BE(1);
        const slice = b.subarray(5, 5 + msgLen);
        const decoded = decodeTriggerableActionsResponse(slice);
        if (decoded.length > 10) {
          found = [...new Set(decoded.map(a => a.action_name))].sort();
          holdable = [...new Set(decoded.filter(a => a.holdable).map(a => a.action_name))].sort();
        }
      } catch (_) {}
      if (found.length <= 10) {
        const str = b.subarray(5).toString('latin1');
        found = [...new Set((str.match(/[a-zA-Z][a-zA-Z0-9_]{3,64}/g) || []).filter(x => /^(v_|emote_|pc_|foip_|headtrack_|hmd_|tractor_beam_|mobiglas|toggleEquipHelmet|toggle_flashlight|visor_wipe)/.test(x)))].sort();
      }
      if (found.length > 10) {
        liveActions = new Set(found);
        if (holdable.length) liveHoldableActions = new Set(holdable);
        actionsSyncInfo = { count: found.length, updatedAt: new Date().toISOString(), source: 'live_patch' };
        try {
          fs.writeFileSync(ACTIONS_CACHE_PATH, JSON.stringify({
            updatedAt: actionsSyncInfo.updatedAt,
            actions: found,
            holdable: [...liveHoldableActions]
          }, null, 2), 'utf8');
        } catch (_) {}
        broadcast('actions_sync', { ...actionsSyncInfo, holdable: [...liveHoldableActions] });
      }
    });
    req.end(Buffer.from([0, 0, 0, 0, 0]));
  } catch (_) {}
}

function resolveLiveAction(requested, fallbacks) {
  if (liveActions.size === 0 || liveActions.has(requested)) return requested;
  if (Array.isArray(fallbacks)) {
    for (const fb of fallbacks) {
      if (liveActions.has(fb)) return fb;
    }
  }
  return requested;
}

// Auto-discover passphrase from StarDeck global settings if user hasn't set config.json yet
function tryFindStarDeckPassphrase() {
  try {
    const appData = process.env.APPDATA;
    if (!appData) return '';
    const candidates = [
      path.join(appData, 'Elgato', 'StreamDeck', 'Plugins', 'com.cloudimperiumgames.stardeck.sdPlugin'),
      path.join(appData, 'Elgato', 'StreamDeck', 'Data')
    ];
    for (const dir of candidates) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.toLowerCase().includes('stardeck') && !entry.endsWith('.json')) continue;
        const full = path.join(dir, entry);
        if (!fs.statSync(full).isFile() || fs.statSync(full).size > 256 * 1024) continue;
        const txt = fs.readFileSync(full, 'utf8');
        const m = txt.match(/"(?:passphrase|telemetry_passphrase|token)"\s*:\s*"([^"]+)"/i);
        if (m && m[1] && m[1].trim().length > 0) return m[1].trim();
      }
    }
  } catch (_) {}
  return '';
}

function loadConfig() {
  const defaults = {
    host: '127.0.0.1',
    port: 2942,
    passphrase: '',
    discordToken: '',
    discordUserId: '',
    weatherCity: '',
    pttMode: 'continuous',
    pttKey: 'F9'
  };
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      const cfg = Object.assign(defaults, parsed);
      if (!cfg.passphrase) cfg.passphrase = tryFindStarDeckPassphrase();
      return cfg;
    }
  } catch (_) {}
  defaults.passphrase = tryFindStarDeckPassphrase();
  try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaults, null, 2), 'utf8'); } catch (_) {}
  return defaults;
}

function saveConfig(partial) {
  const current = loadConfig();
  const validModes = new Set(['continuous', 'ptt_hold', 'ptt_toggle']);
  const nextMode = typeof partial.pttMode === 'string' && validModes.has(partial.pttMode) ? partial.pttMode : (current.pttMode || 'continuous');
  const next = {
    host: (partial.host || current.host || '127.0.0.1').trim(),
    port: Number(partial.port) || current.port || 2942,
    passphrase: typeof partial.passphrase === 'string' ? partial.passphrase.trim() : current.passphrase,
    discordToken: typeof partial.discordToken === 'string' ? partial.discordToken.trim() : (current.discordToken || ''),
    discordUserId: typeof partial.discordUserId === 'string' ? partial.discordUserId.trim() : (current.discordUserId || ''),
    weatherCity: typeof partial.weatherCity === 'string' ? partial.weatherCity.trim() : (current.weatherCity || ''),
    pttMode: nextMode,
    pttKey: typeof partial.pttKey === 'string' ? partial.pttKey.trim().toUpperCase() : (current.pttKey || 'F9')
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

let config = loadConfig();
let lastStatus = { state: 'waiting', message: 'Esperando conexión con Star Citizen (127.0.0.1:2942)...', hasPassphrase: Boolean(config.passphrase) };
let lastFrame = null;
let cachedContractDetails = null;
const sseClients = new Set();

function broadcast(eventName, payload) {
  if (sseClients.size === 0) return;
  const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try { res.write(msg); } catch (_) { sseClients.delete(res); }
  }
}

const discordMusic = DiscordMusicController
  ? new DiscordMusicController((st) => broadcast('discord_status', st))
  : null;
const uexMarket = UexMarketService
  ? new UexMarketService((summary) => broadcast('market_sync', summary))
  : null;
const scEncyclopedia = ScEncyclopediaService ? new ScEncyclopediaService() : null;
const keySender = KeySender
  ? new KeySender((pressed) => {
      const hk = parseHotkeySpec(config.pttKey || 'F9');
      broadcast('ptt_state', { pressed, mode: config.pttMode || 'continuous', key: hk.spec, label: hk.label });
    })
  : null;

function applyPttConfig() {
  if (!keySender) return;
  const activeKey = (config.pttMode && config.pttMode !== 'continuous' && config.pttKey) ? config.pttKey : 'NONE';
  keySender.setPttHotkey(activeKey).catch(() => {});
}

// Smart Emergency Space Brake (holds X and auto-releases at <= 2 m/s via live 20 Hz telemetry!)
let brakeActive = false;
let brakeStartedAt = 0;
let brakeMonitorTimer = null;

async function releaseEmergencyBrake(reason = 'stopped') {
  if (brakeMonitorTimer) { clearInterval(brakeMonitorTimer); brakeMonitorTimer = null; }
  const wasActive = brakeActive;
  brakeActive = false;
  if (keySender) {
    try { await keySender.setBrake(false); } catch (_) {}
  }
  if (wasActive) {
    broadcast('brake_status', { active: false, reason });
  }
  return { ok: true, active: false, reason };
}

async function engageEmergencyBrake() {
  if (!keySender) return { ok: false, error: 'Módulo de teclas no disponible.' };
  if (brakeMonitorTimer) { clearInterval(brakeMonitorTimer); brakeMonitorTimer = null; }
  brakeActive = true;
  brakeStartedAt = Date.now();
  const r = await keySender.setBrake(true);
  if (!r || !r.ok) {
    brakeActive = false;
    return { ok: false, error: 'No pude activar el freno de emergencia.' };
  }
  broadcast('brake_status', { active: true });

  brakeMonitorTimer = setInterval(() => {
    if (!brakeActive) {
      clearInterval(brakeMonitorTimer);
      brakeMonitorTimer = null;
      return;
    }
    const elapsed = Date.now() - brakeStartedAt;
    const v = lastFrame && lastFrame.vehicle && lastFrame.vehicle.state ? lastFrame.vehicle.state : null;
    const inst = v && v.flight && v.flight.instruments ? v.flight.instruments : null;
    const hasLiveSpeed = inst && typeof inst.speed === 'number';
    if (hasLiveSpeed) {
      if (elapsed >= 350 && inst.speed <= 2.2) {
        releaseEmergencyBrake('stopped');
        return;
      }
      if (elapsed >= 15000) {
        releaseEmergencyBrake('timeout');
        return;
      }
    } else if (elapsed >= 4000) {
      releaseEmergencyBrake('timeout');
    }
  }, 100);

  return { ok: true, active: true };
}

// Smart Target Scanner: enters official Scan Mode (v_set_scan_mode) ONLY, then holds LMB for 4.2s to charge 0%->100% scan ring!
let scanHoldTimer = null;
let scanHolding = false;

async function stopTargetScan(exitToGuns = false) {
  if (scanHoldTimer) { clearTimeout(scanHoldTimer); scanHoldTimer = null; }
  if (scanHolding && keySender) {
    scanHolding = false;
    try { await keySender.setMouseLeft(false); } catch (_) {}
  }
  if (exitToGuns) {
    await triggerGameAction(resolveLiveAction('v_set_guns_mode', ['v_set_flight_mode']), 0);
  }
  return { ok: true, scanning: false };
}

async function startTargetScan(holdMs = 4200) {
  if (scanHoldTimer) { clearTimeout(scanHoldTimer); scanHoldTimer = null; }
  if (scanHolding && keySender) {
    scanHolding = false;
    try { await keySender.setMouseLeft(false); } catch (_) {}
  }
  // 1. Switch into official Scan Mode via Telemetry API (idempotent — NEVER accidentally exits Scan Mode or fires weapons!)
  const modeRes = await triggerGameAction(resolveLiveAction('v_set_scan_mode', []), 0);
  if (!modeRes || !modeRes.ok) {
    return { ok: false, status: modeRes ? modeRes.status : 'SCAN_MODE_FAILED', error: 'No pude activar el modo escáner (verifica estar sentado en la cabina en modo SCM).' };
  }
  // 2. Wait 350ms for Scan HUD to initialize, then hold Left Mouse Button to charge 0% -> 100% target scan
  const safeHold = Math.max(1500, Math.min(6000, Number(holdMs) || 4200));
  setTimeout(async () => {
    if (!keySender) return;
    scanHolding = true;
    await keySender.setMouseLeft(true);
    scanHoldTimer = setTimeout(async () => {
      scanHoldTimer = null;
      if (scanHolding) {
        scanHolding = false;
        try { await keySender.setMouseLeft(false); } catch (_) {}
        broadcast('scan_status', { active: false, completed: true });
      }
    }, safeHold);
  }, 350);
  return { ok: true, scanning: true, holdMs: safeHold };
}

process.on('SIGINT', () => {
  if (brakeActive && keySender) keySender.setBrake(false);
  if (scanHolding && keySender) keySender.setMouseLeft(false);
  process.exit(0);
});
process.on('SIGTERM', () => {
  if (brakeActive && keySender) keySender.setBrake(false);
  if (scanHolding && keySender) keySender.setMouseLeft(false);
  process.exit(0);
});

function setStatus(state, message) {
  lastStatus = { state, message, hasPassphrase: Boolean(config.passphrase), host: config.host, port: config.port };
  broadcast('status', lastStatus);
}

// Native gRPC over HTTP/2 client to Star Citizen GameTelemetryService/TelemetryStream
let h2Session = null;
let h2Stream = null;
let reconnectTimer = null;

function disconnectGrpc() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (h2Stream) { try { h2Stream.close(); } catch (_) {} h2Stream = null; }
  if (h2Session) { try { h2Session.close(); } catch (_) {} h2Session = null; }
}

function scheduleReconnect(delayMs) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectGrpc, delayMs);
}

function connectGrpc() {
  disconnectGrpc();
  if (!config.passphrase) {
    // Re-check StarDeck in case user configured it recently
    const found = tryFindStarDeckPassphrase();
    if (found) {
      config.passphrase = found;
    } else {
      setStatus('needs_passphrase', 'Falta la clave de Telemetría: cópiala en Star Citizen (Opciones → Comms, FOIP y Telemetría) y pégala arriba en ⚙ Telemetría.');
      scheduleReconnect(4000);
      return;
    }
  }

  const target = `http://${config.host}:${config.port}`;
  setStatus('connecting', `Conectando a Star Citizen en ${config.host}:${config.port}...`);

  let session;
  try {
    session = http2.connect(target);
  } catch (err) {
    setStatus('waiting', 'Esperando a que Star Citizen inicie la Telemetría local...');
    scheduleReconnect(2500);
    return;
  }
  h2Session = session;

  session.on('error', () => {
    setStatus('waiting', 'Star Citizen no detectado en puerto ' + config.port + ' (reintentando automáticamente)...');
    scheduleReconnect(2500);
  });

  session.on('close', () => {
    if (h2Session === session) {
      h2Session = null;
      scheduleReconnect(2500);
    }
  });

  const req = session.request({
    ':method': 'POST',
    ':path': '/sc.game.telemetry.v1.GameTelemetryService/TelemetryStream',
    'content-type': 'application/grpc',
    'te': 'trailers',
    'authorization': `Bearer ${config.passphrase}`
  });
  h2Stream = req;

  // Send empty 5-byte gRPC frame for TelemetryStreamRequest {}
  req.end(Buffer.from([0, 0, 0, 0, 0]));

  let rxBuf = Buffer.alloc(0);
  let grpcStatus = null;
  let grpcMessage = '';

  req.on('response', (headers) => {
    if (headers['grpc-status']) grpcStatus = headers['grpc-status'];
    if (headers['grpc-message']) grpcMessage = decodeURIComponent(headers['grpc-message']);
    if (!grpcStatus || grpcStatus === '0') {
      setStatus('live', 'EN VIVO · Telemetría 20 Hz conectada');
      setTimeout(syncLiveActionsFromGame, 800);
    }
  });

  req.on('trailers', (trailers) => {
    if (trailers['grpc-status']) grpcStatus = trailers['grpc-status'];
    if (trailers['grpc-message']) grpcMessage = decodeURIComponent(trailers['grpc-message']);
  });

  req.on('data', (chunk) => {
    rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
    while (rxBuf.length >= 5) {
      const compressed = rxBuf[0];
      const msgLen = rxBuf.readUInt32BE(1);
      if (rxBuf.length < 5 + msgLen) break;
      const msgBytes = rxBuf.subarray(5, 5 + msgLen);
      rxBuf = rxBuf.subarray(5 + msgLen);
      if (compressed === 0) {
        try {
          const decoded = decodeTelemetryResponse(msgBytes);
          // Persist contract details across frames (API sends details only once per revision)
          if (decoded.actor && decoded.actor.state && decoded.actor.state.tracked_contract) {
            if (decoded.actor.state.tracked_contract.details) {
              cachedContractDetails = decoded.actor.state.tracked_contract.details;
            } else if (cachedContractDetails) {
              decoded.actor.state.tracked_contract.details = cachedContractDetails;
            }
          } else {
            cachedContractDetails = null;
          }
          lastFrame = decoded;
          if (lastStatus.state !== 'live') {
            setStatus('live', 'EN VIVO · Telemetría 20 Hz conectada');
          }
          broadcast('telemetry', decoded);
        } catch (_) {}
      }
    }
  });

  req.on('end', () => {
    if (grpcStatus === '16') {
      setStatus('auth_error', 'Clave de Telemetría incorrecta o regenerada. Actualízala en ⚙ Telemetría.');
      scheduleReconnect(5000);
    } else if (grpcStatus === '8') {
      setStatus('auth_error', 'Límite temporal de intentos en Star Citizen. Reintentando...');
      scheduleReconnect(2000);
    } else if (grpcStatus === '14') {
      setStatus('waiting', 'Telemetría no activada o sin clave en Star Citizen (Opciones → Comms/Telemetría).');
      scheduleReconnect(3000);
    } else {
      setStatus('waiting', grpcMessage || 'Stream cerrado. Esperando reconexión con Star Citizen...');
      scheduleReconnect(2500);
    }
  });

  req.on('error', () => {
    setStatus('waiting', 'Esperando a que Star Citizen inicie la Telemetría local...');
    scheduleReconnect(2500);
  });
}

// Dynamic Weather Service (auto-detects user's real city by public IP or optional config.weatherCity)
const WEATHER_TTL_MS = 10 * 60 * 1000;
const GEO_TTL_MS = 6 * 60 * 60 * 1000;
const weatherCacheMap = new Map();
let autoGeoCache = { ts: 0, city: '', lat: null, lon: null };

function describeWeatherCode(code) {
  const c = Number(code);
  if (c === 0) return { es: 'cielo despejado', en: 'clear sky' };
  if (c === 1) return { es: 'mayormente despejado', en: 'mainly clear' };
  if (c === 2) return { es: 'parcialmente nublado', en: 'partly cloudy' };
  if (c === 3) return { es: 'nublado', en: 'overcast' };
  if (c === 45 || c === 48) return { es: 'con neblina', en: 'foggy' };
  if (c >= 51 && c <= 57) return { es: 'con llovizna', en: 'with light drizzle' };
  if (c >= 61 && c <= 67) return { es: 'con lluvia', en: 'rainy' };
  if (c >= 71 && c <= 77) return { es: 'con nieve', en: 'snowy' };
  if (c >= 80 && c <= 82) return { es: 'con chubascos', en: 'with rain showers' };
  if (c >= 95) return { es: 'con tormenta eléctrica', en: 'with thunderstorms' };
  return { es: 'variable', en: 'variable' };
}

function fetchHttpsJson(url, timeoutMs = 6500) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'MonkeysVoice/2.1', 'Accept': 'application/json' } }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timeout consultando servicio externo')));
  });
}

async function detectLocalGeo() {
  if (autoGeoCache.lat !== null && (Date.now() - autoGeoCache.ts) < GEO_TTL_MS) {
    return autoGeoCache;
  }
  // Primary: ipwho.is (HTTPS, free, no API key)
  try {
    const d = await fetchHttpsJson('https://ipwho.is/', 5000);
    if (d && d.success !== false && typeof d.latitude === 'number' && typeof d.longitude === 'number') {
      const label = d.city ? (d.country ? `${d.city}, ${d.country}` : d.city) : (d.country || 'tu ubicación');
      autoGeoCache = { ts: Date.now(), city: label, lat: d.latitude, lon: d.longitude };
      return autoGeoCache;
    }
  } catch (_) {}
  // Fallback: get.geojs.io
  try {
    const g = await fetchHttpsJson('https://get.geojs.io/v1/ip/geo.json', 5000);
    const lat = Number(g && g.latitude);
    const lon = Number(g && g.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const label = g.city ? (g.country ? `${g.city}, ${g.country}` : g.city) : (g.country || 'tu ubicación');
      autoGeoCache = { ts: Date.now(), city: label, lat, lon };
      return autoGeoCache;
    }
  } catch (_) {}
  throw new Error('No pude detectar tu ubicación automáticamente');
}

async function geocodeCity(name) {
  const geo = await fetchHttpsJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=es&format=json`, 6000);
  const first = geo && Array.isArray(geo.results) ? geo.results[0] : null;
  if (first && typeof first.latitude === 'number' && typeof first.longitude === 'number') {
    return {
      city: first.country ? `${first.name}, ${first.country}` : first.name,
      lat: first.latitude,
      lon: first.longitude
    };
  }
  throw new Error(`No encontré la ciudad "${name}"`);
}

async function getLiveWeather(cityQuery) {
  const requested = String(cityQuery || '').trim();
  const configuredCity = String(config.weatherCity || '').trim();
  const targetQuery = requested || configuredCity;
  const cacheKey = (targetQuery || '__auto__').toLowerCase();
  const cached = weatherCacheMap.get(cacheKey);
  if (cached && (Date.now() - cached.ts) < WEATHER_TTL_MS) {
    return cached.data;
  }

  let loc;
  if (targetQuery) {
    loc = await geocodeCity(targetQuery);
  } else {
    loc = await detectLocalGeo();
  }

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;
  const raw = await fetchHttpsJson(url, 6500);
  const cur = raw && raw.current ? raw.current : null;
  if (!cur || typeof cur.temperature_2m !== 'number') {
    throw new Error('Sin datos de temperatura disponibles');
  }
  const desc = describeWeatherCode(cur.weather_code);
  const payload = {
    ok: true,
    city: loc.city,
    tempC: Math.round(cur.temperature_2m),
    tempExact: Number(cur.temperature_2m.toFixed(1)),
    feelsLikeC: typeof cur.apparent_temperature === 'number' ? Math.round(cur.apparent_temperature) : Math.round(cur.temperature_2m),
    humidity: typeof cur.relative_humidity_2m === 'number' ? Math.round(cur.relative_humidity_2m) : null,
    windKmh: typeof cur.wind_speed_10m === 'number' ? Math.round(cur.wind_speed_10m) : null,
    conditionEs: desc.es,
    conditionEn: desc.en,
    autoDetected: !targetQuery,
    updatedAt: new Date().toISOString()
  };
  weatherCacheMap.set(cacheKey, { ts: Date.now(), data: payload });
  if (weatherCacheMap.size > 30) {
    const firstKey = weatherCacheMap.keys().next().value;
    weatherCacheMap.delete(firstKey);
  }
  return payload;
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    fs.createReadStream(HTML_PATH).pipe(res);
    return;
  }

  if (req.method === 'GET' && (req.url === '/voice' || req.url.startsWith('/voice?'))) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    fs.createReadStream(VOICE_HTML_PATH).pipe(res);
    return;
  }

  if (req.method === 'GET' && req.url === '/favicon.ico') {
    if (fs.existsSync(ICON_PATH)) {
      res.writeHead(200, { 'Content-Type': 'image/x-icon', 'Cache-Control': 'public, max-age=3600' });
      fs.createReadStream(ICON_PATH).pipe(res);
      return;
    }
  }

  if (req.method === 'GET' && (req.url === '/monkeys-bg.jpg' || req.url.startsWith('/monkeys-bg.jpg?'))) {
    if (fs.existsSync(BG_PATH)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600' });
      fs.createReadStream(BG_PATH).pipe(res);
      return;
    }
  }

  if (req.method === 'GET' && req.url === '/api/actions') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ...actionsSyncInfo, actions: [...liveActions], holdable: [...liveHoldableActions] }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/sync') {
    syncLiveActionsFromGame();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ...actionsSyncInfo }));
    return;
  }

  if (req.method === 'GET' && req.url === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
    res.write(`event: status\ndata: ${JSON.stringify(lastStatus)}\n\n`);
    res.write(`event: actions_sync\ndata: ${JSON.stringify({ ...actionsSyncInfo, holdable: [...liveHoldableActions] })}\n\n`);
    const hkInit = parseHotkeySpec(config.pttKey || 'F9');
    res.write(`event: ptt_config\ndata: ${JSON.stringify({ mode: config.pttMode || 'continuous', key: hkInit.spec, label: hkInit.label })}\n\n`);
    if (discordMusic) res.write(`event: discord_status\ndata: ${JSON.stringify(discordMusic.getStatus())}\n\n`);
    if (uexMarket) res.write(`event: market_sync\ndata: ${JSON.stringify(uexMarket.getSummary())}\n\n`);
    if (lastFrame) res.write(`event: telemetry\ndata: ${JSON.stringify(lastFrame)}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/config') {
    const hk = parseHotkeySpec(config.pttKey || 'F9');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      host: config.host,
      port: config.port,
      hasPassphrase: Boolean(config.passphrase),
      hasDiscordToken: Boolean(config.discordToken),
      discordUserId: config.discordUserId || '',
      weatherCity: config.weatherCity || '',
      detectedCity: autoGeoCache.city || '',
      pttMode: config.pttMode || 'continuous',
      pttKey: hk.spec === 'NONE' ? 'F9' : hk.spec,
      pttKeyLabel: hk.spec === 'NONE' ? 'F9' : hk.label
    }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/ptt/capture') {
    if (!keySender) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
    }
    keySender.captureNextHotkey(10000).then((r) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r || { ok: false, status: 'TIMEOUT' }));
    }).catch(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, status: 'ERROR' }));
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/ptt/cancel-capture') {
    if (keySender) keySender.cancelCapture().catch(() => {});
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/config') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 8192) req.destroy(); });
    req.on('end', async () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const prevToken = config.discordToken;
        const prevUser = config.discordUserId;
        const prevWeather = config.weatherCity;
        const prevPttMode = config.pttMode;
        const prevPttKey = config.pttKey;
        config = saveConfig(parsed);
        if (typeof parsed.passphrase === 'string' || parsed.host || parsed.port) connectGrpc();
        if (config.weatherCity !== prevWeather) weatherCacheMap.clear();
        if (config.pttMode !== prevPttMode || config.pttKey !== prevPttKey) {
          applyPttConfig();
          const hkNow = parseHotkeySpec(config.pttKey || 'F9');
          broadcast('ptt_config', { mode: config.pttMode, key: hkNow.spec, label: hkNow.label });
        }
        let discordSt = discordMusic ? discordMusic.getStatus() : null;
        const tokenChanged = config.discordToken !== prevToken || typeof parsed.discordToken === 'string';
        if (discordMusic && (tokenChanged || (config.discordToken && !discordMusic.state.connected))) {
          discordSt = await discordMusic.connect(config);
        } else if (discordMusic && config.discordUserId !== prevUser) {
          discordSt = await discordMusic.updateTargetUser(config.discordUserId);
        }
        const hkOut = parseHotkeySpec(config.pttKey || 'F9');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          hasPassphrase: Boolean(config.passphrase),
          hasDiscordToken: Boolean(config.discordToken),
          discordUserId: config.discordUserId || '',
          weatherCity: config.weatherCity || '',
          pttMode: config.pttMode,
          pttKey: hkOut.spec === 'NONE' ? 'F9' : hkOut.spec,
          pttKeyLabel: hkOut.spec === 'NONE' ? 'F9' : hkOut.label,
          discord: discordSt
        }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'GET' && req.url === '/api/discord/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(discordMusic ? discordMusic.getStatus() : { available: false, connected: false, error: 'Módulo Discord no instalado.' }));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/discord/voice-users') {
    if (!discordMusic) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ ok: false, connected: false, users: [], error: 'Módulo Discord no disponible.' }));
    }
    discordMusic.listVoiceUsers().then((data) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    }).catch((e) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    });
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/api/encyclopedia/ship')) {
    if (!scEncyclopedia) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'Enciclopedia no disponible.' }));
    }
    const u = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`);
    const name = u.searchParams.get('name') || '';
    scEncyclopedia.lookupShip(name).then((data) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    }).catch((e) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    });
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/api/encyclopedia/craft-list')) {
    if (!scEncyclopedia) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'Enciclopedia no disponible.' }));
    }
    const u = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`);
    const cat = u.searchParams.get('cat') || '';
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scEncyclopedia.listCraftableCatalog(cat)));
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/api/encyclopedia/craft-search')) {
    if (!scEncyclopedia) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, items: [], error: 'Enciclopedia no disponible.' }));
    }
    const u = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`);
    const query = u.searchParams.get('q') || '';
    const category = u.searchParams.get('cat') || '';
    const mineral = u.searchParams.get('mineral') || '';
    const limit = Number(u.searchParams.get('limit')) || 30;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scEncyclopedia.searchBlueprints({ query, category, mineral, limit })));
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/api/encyclopedia/craft')) {
    if (!scEncyclopedia) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'Enciclopedia no disponible.' }));
    }
    const u = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`);
    const q = u.searchParams.get('q') || '';
    scEncyclopedia.lookupCrafting(q).then((data) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    }).catch((e) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    });
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/api/encyclopedia/item')) {
    if (!scEncyclopedia) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'Enciclopedia no disponible.' }));
    }
    const u = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`);
    const q = u.searchParams.get('q') || '';
    const sys = u.searchParams.get('sys') || '';
    scEncyclopedia.lookupItem(q, sys).then((data) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    }).catch((e) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    });
    return;
  }

  if (req.method === 'GET' && req.url === '/api/market/summary') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(uexMarket ? uexMarket.getSummary() : { ok: false, error: 'Módulo de comercio no disponible.' }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/market/refresh') {
    if (!uexMarket) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'Módulo de comercio no disponible.' }));
    }
    uexMarket.refresh(true).then((summary) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(summary));
    }).catch((e) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/discord/music') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      try {
        if (!discordMusic) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo Discord no disponible.' }));
        }
        const { action, query, value } = JSON.parse(body || '{}');
        let r = { ok: false, error: 'Acción desconocida' };
        if (action === 'play') r = await discordMusic.play(String(query || '').trim());
        else if (action === 'follow') r = await discordMusic.followNow();
        else if (action === 'pause') r = discordMusic.pause();
        else if (action === 'resume') r = discordMusic.resume();
        else if (action === 'skip') r = discordMusic.skip();
        else if (action === 'stop') r = discordMusic.stop();
        else if (action === 'leave') r = discordMusic.leave();
        else if (action === 'vol_up') r = discordMusic.setVolume(discordMusic.volume + 0.2);
        else if (action === 'vol_down') r = discordMusic.setVolume(discordMusic.volume - 0.2);
        else if (action === 'volume') r = discordMusic.setVolume(Number(value) / 100);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(r));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/target-lock') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        if (!keySender) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
        }
        const { action, slot } = JSON.parse(body || '{}');
        if (action === 'unlock_all') {
          await keySender.sendPowerKey({ key: 'TARGET', alt: true, count: 1, holdMs: 65 });
          await new Promise(r => setTimeout(r, 90));
          const r = await keySender.sendPowerKey({ key: 'PINCLEAR', alt: false, count: 1, holdMs: 65 });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ...r, action: 'unlock_all', key: 'Alt+T + 0', alt: false }));
        }
        if (action === 'pin_hostiles') {
          const wait = (ms) => new Promise(r => setTimeout(r, ms));
          for (const pinKey of ['PIN1', 'PIN2', 'PIN3']) {
            await keySender.sendPowerKey({ key: 'HOSTILE', alt: false, count: 1, holdMs: 60 });
            await wait(110);
            await keySender.sendPowerKey({ key: pinKey, alt: true, count: 1, holdMs: 65 });
            await wait(110);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, action: 'pin_hostiles', key: '5 + Alt+1/2/3', alt: false }));
        }
        let key = 'TARGET', alt = false;
        if (action === 'unlock') { key = 'TARGET'; alt = true; }
        else if (action === 'hostile') { key = 'HOSTILE'; }
        else if (action === 'attacker') { key = 'ATTACKER'; }
        else if (action === 'friendly') { key = 'FRIENDLY'; }
        else if (action === 'cycle_all') { key = 'ALLTARGETS'; }
        else if (action === 'pin_set' && (slot === 1 || slot === 2 || slot === 3)) { key = 'PIN' + slot; alt = true; }
        else if (action === 'pin_select' && (slot === 1 || slot === 2 || slot === 3)) { key = 'PIN' + slot; alt = false; }
        const r = await keySender.sendPowerKey({ key, alt, count: 1, holdMs: 65 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...r, action: action || 'lock', key, alt }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/scan-target') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        const { action, holdMs } = JSON.parse(body || '{}');
        const r = action === 'exit'
          ? await stopTargetScan(true)
          : (action === 'stop' ? await stopTargetScan(false) : await startTargetScan(holdMs));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(r));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/countermeasures') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        if (!keySender) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
        }
        const { type = 'decoy', count = 1 } = JSON.parse(body || '{}');
        const safeCount = Math.max(1, Math.min(5, Math.round(Number(count) || 1)));
        const cms = lastFrame && lastFrame.weapons && Array.isArray(lastFrame.weapons.countermeasures)
          ? lastFrame.weapons.countermeasures
          : [];
        const decoyObj = cms.find(c => c.type === 1);
        const noiseObj = cms.find(c => c.type === 2);
        const decoyLeft = decoyObj ? decoyObj.amount : null;
        const noiseLeft = noiseObj ? noiseObj.amount : null;

        let ok = false;
        let keys = 'H';
        if (type === 'both') {
          const r1 = await keySender.sendPowerKey({ key: 'DECOY', alt: false, count: safeCount, holdMs: 55 });
          await new Promise(r => setTimeout(r, 70));
          const r2 = await keySender.sendPowerKey({ key: 'NOISE', alt: false, count: 1, holdMs: 55 });
          ok = Boolean((r1 && r1.ok) || (r2 && r2.ok));
          keys = safeCount > 1 ? `H×${safeCount} + J` : 'H + J';
        } else if (type === 'noise') {
          const r = await keySender.sendPowerKey({ key: 'NOISE', alt: false, count: safeCount, holdMs: 55 });
          ok = Boolean(r && r.ok);
          keys = safeCount > 1 ? `J×${safeCount}` : 'J';
        } else {
          const r = await keySender.sendPowerKey({ key: 'DECOY', alt: false, count: safeCount, holdMs: 55 });
          ok = Boolean(r && r.ok);
          keys = safeCount > 1 ? `H×${safeCount}` : 'H';
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok, type, count: safeCount, keys, decoyLeft, noiseLeft }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/brake') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        const { action } = JSON.parse(body || '{}');
        const r = action === 'release' ? await releaseEmergencyBrake('manual') : await engageEmergencyBrake();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(r));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/ship-repair') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 512) req.destroy(); });
    req.on('end', async () => {
      try {
        if (body) JSON.parse(body);
        if (!keySender) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
        }
        const r = await keySender.sendPowerKey({ key: 'SHIP_REPAIR', alt: true, count: 1, holdMs: 75 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...r, key: 'Alt+F12' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/discord-stream') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 512) req.destroy(); });
    req.on('end', async () => {
      try {
        if (!keySender) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
        }
        const r = await keySender.sendPowerKey({ key: 'DISCORD_STREAM', alt: true, count: 1, holdMs: 75 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...r, key: 'Alt+F11' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/turret-control') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        if (!keySender) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
        }
        const { control } = JSON.parse(body || '{}');
        const map = {
          mouse_mode: { key: 'TURRET_Q', holdMs: 70, label: 'Q' },
          gyro:       { key: 'TURRET_E', holdMs: 70, label: 'E' },
          recenter:   { key: 'TURRET_C', holdMs: 650, label: 'Hold C' },
          freelook:   { key: 'TURRET_Z', holdMs: 70, label: 'Z' },
          position:   { key: 'TURRET_S', holdMs: 70, label: 'S' }
        };
        const spec = map[control];
        if (!spec) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Control de torreta desconocido' }));
        }
        const r = await keySender.sendPowerKey({ key: spec.key, alt: false, count: 1, holdMs: spec.holdMs });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...r, control, key: spec.label }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/turret-exit') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        if (!keySender) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
        }
        const { mode } = JSON.parse(body || '{}');
        const isSeat = mode === 'seat';
        const holdMs = isSeat ? 850 : 75;
        const r = await keySender.sendPowerKey({ key: 'EXIT_TURRET', alt: false, count: 1, holdMs });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...r, mode: isSeat ? 'seat' : 'remote', key: isSeat ? 'Hold Y' : 'Y' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/missile-salvo') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', async () => {
      try {
        if (!keySender) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
        }
        const { count } = JSON.parse(body || '{}');
        const target = Math.max(1, Math.min(4, Math.round(Number(count) || 4)));
        // Always reset to 1 first via Left Alt + G so wrap-around can never desync the exact salvo count!
        const rReset = await keySender.sendPowerKey({ key: 'MISSILE_SALVO', alt: true, count: 1, holdMs: 65 });
        let rTap = rReset;
        if (target > 1) {
          await new Promise(r => setTimeout(r, 110));
          rTap = await keySender.sendPowerKey({ key: 'MISSILE_SALVO', alt: false, count: target - 1, holdMs: 65 });
        }
        const keys = target === 1 ? 'Alt+G' : `Alt+G + G×${target - 1}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: Boolean((rReset && rReset.ok) || (rTap && rTap.ok)), count: target, keys }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/power-pip') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 2048) req.destroy(); });
    req.on('end', async () => {
      try {
        if (!keySender) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Módulo de teclas no disponible.' }));
        }
        const { key, alt, count, holdMs } = JSON.parse(body || '{}');
        const r = await keySender.sendPowerKey({ key, alt: Boolean(alt), count, holdMs });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(r));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/action') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      try {
        const { action_name, hold_ms, fallbacks } = JSON.parse(body || '{}');
        if (!action_name || typeof action_name !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'action_name requerido' }));
        }
        const resolved = resolveLiveAction(action_name, fallbacks);
        const r = await triggerGameAction(resolved, hold_ms);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...r, resolved }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/api/weather')) {
    const u = new URL(req.url, `http://127.0.0.1:${HTTP_PORT}`);
    const city = u.searchParams.get('city') || '';
    getLiveWeather(city).then((data) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    }).catch((e) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: e.message || 'No pude consultar el clima' }));
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/clipboard') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const { text } = JSON.parse(body || '{}');
        const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
        if (!clean) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'text requerido' }));
        }
        const { spawn } = require('node:child_process');
        const clip = spawn('clip.exe', [], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
        clip.on('error', () => {});
        clip.stdin.end(clean, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, text: clean }));
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'JSON inválido' }));
      }
    });
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, status: lastStatus.state }));
    return;
  }

  res.writeHead(404);
  res.end('Not Found');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`HUD server already running on http://127.0.0.1:${HTTP_PORT}`);
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});

server.listen(HTTP_PORT, '127.0.0.1', () => {
  console.log(`Star Citizen Telemetry HUD listening on http://127.0.0.1:${HTTP_PORT}`);
  connectGrpc();
  if (discordMusic && config.discordToken) {
    discordMusic.connect(config).catch(() => {});
  }
  if (uexMarket) {
    uexMarket.start();
  }
  if (scEncyclopedia) {
    scEncyclopedia.start();
  }
  if (keySender) {
    keySender.start();
    applyPttConfig();
  }
  // Pre-warm dynamic geolocation in background so first weather query is instant
  if (!config.weatherCity) {
    detectLocalGeo().catch(() => {});
  }
});
