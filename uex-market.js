'use strict';

const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const CACHE_PATH = path.join(__dirname, 'uex-market-cache.json');
const REFRESH_MS = 15 * 60 * 1000; // Auto-sync every 15 minutes
const UEX_BASE = 'https://api.uexcorp.space/2.0';

function fetchJson(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'MonkeysVoice-SC-HUD/1.0',
        'Accept': 'application/json'
      }
    }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout fetching ${url}`));
    });
  });
}

function normKey(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTerminalLabel(t) {
  if (!t) return { label: 'Terminal desconocida', system: 'Stanton', planet: '' };
  const sys = t.star_system_name || 'Stanton';
  const loc = t.city_name || t.space_station_name || t.outpost_name || t.nickname || t.displayname || t.name || '';
  const body = t.moon_name || t.planet_name || '';
  let label = loc || t.name || 'Terminal';
  // Clean verbose prefixes like "TDD - Trade and Development Division - Area 18" -> "TDD Area 18"
  label = label
    .replace(/^Commodity Shop\s*-\s*/i, '')
    .replace(/Trade and Development Division\s*-\s*/i, '')
    .replace(/^Admin\s*-\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (body && !label.toLowerCase().includes(body.toLowerCase())) {
    label = `${label} (${body})`;
  }
  return { label, system: sys, planet: body || sys };
}

const SALVAGE_SLUGS = {
  rmc: ['recycled material composite', 'rmc'],
  cmat: ['construction materials', 'cmat']
};

const MINING_NAMES = [
  'quantanium', 'stileron', 'riccite', 'taranite', 'bexalite',
  'gold', 'laranite', 'agricium', 'beryl', 'hephaestanite',
  'borase', 'titanium', 'diamond', 'quartz', 'corundum',
  'copper', 'iron', 'tungsten', 'tin', 'ice', 'silicon',
  'lindinium', 'savrilium', 'torite'
];

function computeSummary(commoditiesArr, terminalsArr, pricesArr) {
  const termById = new Map();
  for (const t of terminalsArr) {
    if (!t || !t.id) continue;
    if (Number(t.is_player_owned) === 1) continue;
    if (t.is_available_live === 0) continue;
    termById.set(Number(t.id), {
      id: Number(t.id),
      rawName: t.name || t.displayname || '',
      ...cleanTerminalLabel(t),
      isNqa: Number(t.is_nqa) === 1
    });
  }

  const commById = new Map();
  for (const c of commoditiesArr) {
    if (!c || !c.id) continue;
    if (Number(c.is_buggy) === 1) continue;
    if (c.is_available_live === 0) continue;
    commById.set(Number(c.id), {
      id: Number(c.id),
      name: String(c.name || ''),
      code: String(c.code || ''),
      norm: normKey(c.name),
      kind: String(c.kind || ''),
      isIllegal: Number(c.is_illegal) === 1,
      isMineral: Number(c.is_mineral) === 1 || Number(c.is_extractable) === 1,
      isRaw: Number(c.is_raw) === 1,
      isRefined: Number(c.is_refined) === 1,
      isBuyable: Number(c.is_buyable) === 1,
      isSellable: Number(c.is_sellable) === 1
    });
  }

  const rowsByComm = new Map();
  for (const row of pricesArr) {
    if (!row) continue;
    const cid = Number(row.id_commodity);
    const tid = Number(row.id_terminal);
    if (!commById.has(cid) || !termById.has(tid)) continue;
    if (!rowsByComm.has(cid)) rowsByComm.set(cid, []);
    rowsByComm.get(cid).push(row);
  }

  const stantonCandidates = [];
  const pyroCandidates = [];
  const nyxCandidates = [];
  const illegalCandidates = [];
  const commoditiesLookup = {};
  const miningList = [];
  const salvage = { rmc: null, cmat: null };

  for (const [cid, rows] of rowsByComm.entries()) {
    const comm = commById.get(cid);
    const buys = [];
    const sells = [];

    for (const r of rows) {
      const term = termById.get(Number(r.id_terminal));
      const pBuy = Number(r.price_buy) || 0;
      const pSell = Number(r.price_sell) || 0;
      const scuBuy = Number(r.scu_buy) || Number(r.scu_buy_avg) || 0;
      const scuSell = Number(r.scu_sell) || Number(r.scu_sell_avg) || Number(r.scu_sell_stock) || 0;
      const stBuy = Number(r.status_buy) || 0;
      const stSell = Number(r.status_sell) || 0;

      if (pBuy > 0 && (stBuy > 0 || scuBuy > 0)) {
        buys.push({
          tid: term.id,
          label: term.label,
          system: term.system,
          price: Math.round(pBuy),
          scu: Math.round(scuBuy),
          status: stBuy
        });
      }
      if (pSell > 0 && (stSell > 0 || scuSell > 0 || pSell > 0)) {
        // Require either positive status_sell or positive demand/stock so dead entries are avoided
        if (stSell > 0 || scuSell > 0) {
          sells.push({
            tid: term.id,
            label: term.label,
            system: term.system,
            price: Math.round(pSell),
            scu: Math.round(scuSell),
            status: stSell
          });
        }
      }
    }

    buys.sort((a, b) => a.price - b.price);
    sells.sort((a, b) => b.price - a.price);

    const bestBuy = buys[0] || null;
    const bestSell = sells[0] || null;
    const bestSellStanton = sells.find(s => s.system === 'Stanton') || null;
    const bestSellPyro = sells.find(s => s.system === 'Pyro') || null;
    const bestSellNyx = sells.find(s => s.system === 'Nyx') || null;
    const bestBuyStanton = buys.find(b => b.system === 'Stanton') || null;
    const bestBuyPyro = buys.find(b => b.system === 'Pyro') || null;
    const bestBuyNyx = buys.find(b => b.system === 'Nyx') || null;

    if (bestBuy || bestSell) {
      commoditiesLookup[comm.norm] = {
        name: comm.name,
        code: comm.code,
        isIllegal: comm.isIllegal,
        isMineral: comm.isMineral,
        bestBuy: bestBuy ? { label: bestBuy.label, system: bestBuy.system, price: bestBuy.price, scu: bestBuy.scu } : null,
        bestBuyStanton: bestBuyStanton ? { label: bestBuyStanton.label, system: bestBuyStanton.system, price: bestBuyStanton.price, scu: bestBuyStanton.scu } : null,
        bestBuyPyro: bestBuyPyro ? { label: bestBuyPyro.label, system: bestBuyPyro.system, price: bestBuyPyro.price, scu: bestBuyPyro.scu } : null,
        bestBuyNyx: bestBuyNyx ? { label: bestBuyNyx.label, system: bestBuyNyx.system, price: bestBuyNyx.price, scu: bestBuyNyx.scu } : null,
        bestSell: bestSell ? { label: bestSell.label, system: bestSell.system, price: bestSell.price, scu: bestSell.scu } : null,
        bestSellStanton: bestSellStanton ? { label: bestSellStanton.label, system: bestSellStanton.system, price: bestSellStanton.price, scu: bestSellStanton.scu } : null,
        bestSellPyro: bestSellPyro ? { label: bestSellPyro.label, system: bestSellPyro.system, price: bestSellPyro.price, scu: bestSellPyro.scu } : null,
        bestSellNyx: bestSellNyx ? { label: bestSellNyx.label, system: bestSellNyx.system, price: bestSellNyx.price, scu: bestSellNyx.scu } : null
      };
    }

    // Salvage summary
    if (SALVAGE_SLUGS.rmc.includes(comm.norm)) {
      salvage.rmc = {
        name: comm.name,
        stanton: sells.filter(s => s.system === 'Stanton').slice(0, 3),
        pyro: sells.filter(s => s.system === 'Pyro').slice(0, 3),
        nyx: sells.filter(s => s.system === 'Nyx').slice(0, 3),
        best: bestSell
      };
    } else if (SALVAGE_SLUGS.cmat.includes(comm.norm)) {
      salvage.cmat = {
        name: comm.name,
        stanton: sells.filter(s => s.system === 'Stanton').slice(0, 3),
        pyro: sells.filter(s => s.system === 'Pyro').slice(0, 3),
        nyx: sells.filter(s => s.system === 'Nyx').slice(0, 3),
        best: bestSell
      };
    }

    // Mining summary (skip raw ore duplicates if refined exists; keep main sellable minerals)
    if (!comm.isRaw && !comm.isIllegal && bestSell && MINING_NAMES.includes(comm.norm)) {
      miningList.push({
        name: comm.name,
        norm: comm.norm,
        price: bestSell.price,
        bestSell,
        bestSellStanton,
        bestSellPyro,
        bestSellNyx
      });
    }

    // Trade route pairs (only buyable + sellable with real profit)
    if (buys.length && sells.length) {
      const topBuys = buys.slice(0, 10);
      const topSells = sells.slice(0, 10);
      let bestStanton = null;
      let bestPyro = null;
      let bestNyx = null;
      let bestIllegal = null;

      for (const b of topBuys) {
        // Require realistic haulable stock (>= 25 SCU) so we never recommend 1-5 SCU scraps
        if (b.scu < 25) continue;
        for (const s of topSells) {
          if (b.tid === s.tid) continue;
          if (s.scu > 0 && s.scu < 15 && s.status < 2) continue;
          const profit = s.price - b.price;
          if (profit < 200) continue;
          const roi = Math.round((profit / b.price) * 100);
          // Rank by realistic cargo-run profit (capped at 150 SCU per trip)
          const haulScu = Math.min(b.scu, s.scu > 0 ? s.scu : b.scu, 150);
          const score = Math.round(profit * haulScu);
          const route = {
            commodity: comm.name,
            buyAt: b.label,
            buySystem: b.system,
            buyPrice: b.price,
            buyScu: b.scu,
            sellAt: s.label,
            sellSystem: s.system,
            sellPrice: s.price,
            profit,
            roi,
            haulScu,
            estTripProfit: score,
            score,
            isIllegal: comm.isIllegal
          };

          if (comm.isIllegal) {
            if (!bestIllegal || route.score > bestIllegal.score) bestIllegal = route;
          } else {
            if (b.system === 'Stanton' && s.system === 'Stanton') {
              if (!bestStanton || route.score > bestStanton.score) bestStanton = route;
            }
            if (b.system === 'Pyro' || s.system === 'Pyro') {
              if (!bestPyro || route.score > bestPyro.score) bestPyro = route;
            }
            if (b.system === 'Nyx' || s.system === 'Nyx') {
              if (!bestNyx || route.score > bestNyx.score) bestNyx = route;
            }
          }
        }
      }

      if (bestStanton) stantonCandidates.push(bestStanton);
      if (bestPyro) pyroCandidates.push(bestPyro);
      if (bestNyx) nyxCandidates.push(bestNyx);
      if (bestIllegal) illegalCandidates.push(bestIllegal);
    }
  }

  stantonCandidates.sort((a, b) => b.score - a.score);
  pyroCandidates.sort((a, b) => b.score - a.score);
  nyxCandidates.sort((a, b) => b.score - a.score);
  illegalCandidates.sort((a, b) => b.score - a.score);
  miningList.sort((a, b) => b.price - a.price);

  // Build deduplicated live locations list (cities, stations, outposts, moons, planets across Stanton, Pyro, Nyx)
  const locSeen = new Set();
  const locationsList = [];
  for (const t of terminalsArr) {
    if (!t || !t.id || Number(t.is_player_owned) === 1 || t.is_available_live === 0) continue;
    const sys = t.star_system_name || 'Stanton';
    const body = t.moon_name || t.planet_name || '';
    const rawNames = [t.city_name, t.space_station_name, t.outpost_name, t.moon_name, t.planet_name];
    for (const rn of rawNames) {
      const clean = String(rn || '').trim();
      if (!clean || clean.length < 3) continue;
      const key = normKey(clean);
      if (!key || locSeen.has(key)) continue;
      locSeen.add(key);
      locationsList.push({
        name: clean,
        norm: key,
        system: sys,
        where: body && normKey(body) !== key ? body : sys
      });
    }
  }

  return {
    ok: true,
    source: 'UEX Corp Live',
    updatedAt: new Date().toISOString(),
    stats: {
      commodities: commById.size,
      terminals: termById.size,
      priceRows: pricesArr.length
    },
    cargoStanton: stantonCandidates.slice(0, 6),
    cargoPyro: pyroCandidates.slice(0, 6),
    cargoNyx: nyxCandidates.slice(0, 6),
    cargoIllegal: illegalCandidates.slice(0, 5),
    salvage,
    topMinerals: miningList.slice(0, 15),
    commodities: commoditiesLookup,
    locations: locationsList
  };
}

class UexMarketService {
  constructor(onUpdate) {
    this.onUpdate = typeof onUpdate === 'function' ? onUpdate : () => {};
    this.summary = null;
    this.loading = false;
    this.lastError = null;
    this.timer = null;
    this._loadCache();
  }

  _loadCache() {
    try {
      if (fs.existsSync(CACHE_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
        if (parsed && parsed.ok && Array.isArray(parsed.cargoStanton)) {
          this.summary = parsed;
        }
      }
    } catch (_) {}
  }

  _saveCache(summary) {
    try {
      fs.writeFileSync(CACHE_PATH, JSON.stringify(summary), 'utf8');
    } catch (_) {}
  }

  getSummary() {
    if (this.summary) return this.summary;
    return {
      ok: false,
      source: 'pending',
      updatedAt: null,
      loading: this.loading,
      error: this.lastError,
      cargoStanton: [],
      cargoPyro: [],
      cargoIllegal: [],
      salvage: { rmc: null, cmat: null },
      topMinerals: [],
      commodities: {}
    };
  }

  async refresh(force = false) {
    if (this.loading) return this.getSummary();
    if (!force && this.summary && this.summary.updatedAt) {
      const ageMs = Date.now() - Date.parse(this.summary.updatedAt);
      if (Number.isFinite(ageMs) && ageMs < 5 * 60 * 1000) {
        return this.summary;
      }
    }
    this.loading = true;
    try {
      const [cRes, tRes, pRes] = await Promise.all([
        fetchJson(`${UEX_BASE}/commodities`),
        fetchJson(`${UEX_BASE}/terminals`),
        fetchJson(`${UEX_BASE}/commodities_prices_all`)
      ]);
      if (!cRes || !Array.isArray(cRes.data) || !tRes || !Array.isArray(tRes.data) || !pRes || !Array.isArray(pRes.data)) {
        throw new Error('Respuesta incompleta de UEX Corp');
      }
      const computed = computeSummary(cRes.data, tRes.data, pRes.data);
      this.summary = computed;
      this.lastError = null;
      this._saveCache(computed);
      console.log(`[UEX Market] Synced ${computed.stats.priceRows} prices across ${computed.stats.terminals} terminals (${computed.cargoStanton.length} Stanton routes, ${computed.cargoPyro.length} Pyro routes)`);
      this.onUpdate(computed);
      return computed;
    } catch (err) {
      this.lastError = err.message;
      console.error(`[UEX Market] Refresh failed: ${err.message}`);
      return this.getSummary();
    } finally {
      this.loading = false;
    }
  }

  start() {
    this.refresh(false).catch(() => {});
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      this.refresh(true).catch(() => {});
    }, REFRESH_MS);
    if (this.timer.unref) this.timer.unref();
  }
}

module.exports = { UexMarketService };
