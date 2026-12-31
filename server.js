'use strict';

const http = require('node:http');
const https = require('node:https');
const http2 = require('node:http2');
const fs = require('node:fs');
const path = require('node:path');
const { decodeTelemetryResponse } = require('./proto-decoder');
let DiscordMusicController = null;
try { ({ DiscordMusicController } = require('./discord-music')); } catch (_) {}
let UexMarketService = null;
try { ({ UexMarketService } = require('./uex-market')); } catch (_) {}
let ScEncyclopediaService = null;
try { ({ ScEncyclopediaService } = require('./sc-encyclopedia')); } catch (_) {}
let KeySender = null;
try { ({ KeySender } = require('./key-sender')); } catch (_) {}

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
let actionsSyncInfo = { count: 0, updatedAt: null, source: 'cache' };
try {
  if (fs.existsSync(ACTIONS_CACHE_PATH)) {
    const cached = JSON.parse(fs.readFileSync(ACTIONS_CACHE_PATH, 'utf8'));
    if (Array.isArray(cached.actions)) {
      liveActions = new Set(cached.actions);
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
      const str = b.subarray(5).toString('latin1');
      const found = [...new Set((str.match(/[a-z][a-z0-9_]{3,64}/g) || []).filter(x => /^(v_|emote_|pc_)/.test(x)))].sort();
      if (found.length > 10) {
        liveActions = new Set(found);
        actionsSyncInfo = { count: found.length, updatedAt: new Date().toISOString(), source: 'live_patch' };
        try { fs.writeFileSync(ACTIONS_CACHE_PATH, JSON.stringify({ updatedAt: actionsSyncInfo.updatedAt, actions: found }, null, 2), 'utf8'); } catch (_) {}
        broadcast('actions_sync', actionsSyncInfo);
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
  const defaults = { host: '127.0.0.1', port: 2942, passphrase: '', discordToken: '', discordUserId: '' };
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
  const next = {
    host: (partial.host || current.host || '127.0.0.1').trim(),
    port: Number(partial.port) || current.port || 2942,
    passphrase: typeof partial.passphrase === 'string' ? partial.passphrase.trim() : current.passphrase,
    discordToken: typeof partial.discordToken === 'string' ? partial.discordToken.trim() : (current.discordToken || ''),
    discordUserId: typeof partial.discordUserId === 'string' ? partial.discordUserId.trim() : (current.discordUserId || '')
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
const keySender = KeySender ? new KeySender() : null;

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
    rxBuf = Buffer.concat([rxBuf, chunk]);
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

// Local HTTP + SSE Server for the 2nd-monitor HUD
const DEFAULT_WEATHER_CITY = 'Santo Domingo, Ecuador';
const DEFAULT_WEATHER_LAT = -0.253;
const DEFAULT_WEATHER_LON = -79.175;
const WEATHER_TTL_MS = 10 * 60 * 1000;
let weatherCache = { ts: 0, city: DEFAULT_WEATHER_CITY, data: null };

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

function fetchHttpsJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'MonkeysVoice/1.0', 'Accept': 'application/json' } }, (res) => {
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timeout consultando clima')));
  });
}

async function getLiveWeather(cityQuery) {
  const requested = String(cityQuery || '').trim();
  const isDefault = !requested || /santo\s+domingo/i.test(requested);
  if (isDefault && weatherCache.data && (Date.now() - weatherCache.ts) < WEATHER_TTL_MS) {
    return weatherCache.data;
  }
  let lat = DEFAULT_WEATHER_LAT;
  let lon = DEFAULT_WEATHER_LON;
  let cityLabel = DEFAULT_WEATHER_CITY;
  if (!isDefault) {
    try {
      const geo = await fetchHttpsJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(requested)}&count=1&language=es&format=json`);
      const first = geo && Array.isArray(geo.results) ? geo.results[0] : null;
      if (first && typeof first.latitude === 'number' && typeof first.longitude === 'number') {
        lat = first.latitude;
        lon = first.longitude;
        cityLabel = first.country ? `${first.name}, ${first.country}` : first.name;
      }
    } catch (_) {}
  }
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&timezone=America%2FGuayaquil`;
  const raw = await fetchHttpsJson(url);
  const cur = raw && raw.current ? raw.current : null;
  if (!cur || typeof cur.temperature_2m !== 'number') {
    throw new Error('Sin datos de temperatura disponibles');
  }
  const desc = describeWeatherCode(cur.weather_code);
  const payload = {
    ok: true,
    city: cityLabel,
    tempC: Math.round(cur.temperature_2m),
    tempExact: Number(cur.temperature_2m.toFixed(1)),
    feelsLikeC: typeof cur.apparent_temperature === 'number' ? Math.round(cur.apparent_temperature) : Math.round(cur.temperature_2m),
    humidity: typeof cur.relative_humidity_2m === 'number' ? Math.round(cur.relative_humidity_2m) : null,
    windKmh: typeof cur.wind_speed_10m === 'number' ? Math.round(cur.wind_speed_10m) : null,
    conditionEs: desc.es,
    conditionEn: desc.en,
    updatedAt: new Date().toISOString()
  };
  if (isDefault) {
    weatherCache = { ts: Date.now(), city: cityLabel, data: payload };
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
    res.end(JSON.stringify({ ...actionsSyncInfo, actions: [...liveActions] }));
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
    res.write(`event: actions_sync\ndata: ${JSON.stringify(actionsSyncInfo)}\n\n`);
    if (discordMusic) res.write(`event: discord_status\ndata: ${JSON.stringify(discordMusic.getStatus())}\n\n`);
    if (uexMarket) res.write(`event: market_sync\ndata: ${JSON.stringify(uexMarket.getSummary())}\n\n`);
    if (lastFrame) res.write(`event: telemetry\ndata: ${JSON.stringify(lastFrame)}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (req.method === 'GET' && req.url === '/api/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      host: config.host,
      port: config.port,
      hasPassphrase: Boolean(config.passphrase),
      hasDiscordToken: Boolean(config.discordToken),
      discordUserId: config.discordUserId || ''
    }));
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
        config = saveConfig(parsed);
        if (typeof parsed.passphrase === 'string' || parsed.host || parsed.port) connectGrpc();
        let discordSt = discordMusic ? discordMusic.getStatus() : null;
        if (discordMusic && (config.discordToken !== prevToken || config.discordUserId !== prevUser || typeof parsed.discordToken === 'string')) {
          discordSt = await discordMusic.connect(config);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          hasPassphrase: Boolean(config.passphrase),
          hasDiscordToken: Boolean(config.discordToken),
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
  }
});
