'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const SCWIKI_ITEMS = 'https://api.star-citizen.wiki/api/items';
const SCWIKI_BLUEPRINTS = 'https://api.star-citizen.wiki/api/blueprints';
const SCWIKI_VEHICLES = 'https://api.star-citizen.wiki/api/vehicles';
const CACHE_TTL_MS = 30 * 60 * 1000;
const BP_CATALOG_TTL_MS = 60 * 60 * 1000;
const BP_CACHE_FILE = path.join(__dirname, 'sc-blueprints-cache.json');

const MFG_PREFIX_RE = /^(?:rsi|roberts space industries|aegis|aegis dynamics|anvil|anvil aerospace|drake|drake interplanetary|crusader|crusader industries|misc|origin|origin jumpworks|argo|argo astronautics|esperia|banu|mirai|tumbril|consolidated outland|c\.?o\.?|gatac|greycat|kruger|aopoa|vanduul)\s+/i;

const BEST_BY_SIZE = {
  power_plants:      { 1: 'JS-300', 2: 'JS-400', 3: 'JS-500', 4: 'planta capital (tamaño 4)' },
  shield_generators: { 1: 'FR-66 o Palisade', 2: 'FR-76 o Rampart', 3: 'FR-86 o Parapet', 4: 'escudo capital (tamaño 4)' },
  quantum_drives:    { 1: 'VK-00 o Atlas', 2: 'XL-1 o Hemera', 3: 'TS-2', 4: 'motor cuántico capital (tamaño 4)' },
  coolers:           { 1: 'Snowblind o ZeroRush', 2: 'Snowblind o Avalanche', 3: 'Chill-Max o Blizzard', 4: 'refrigerador capital (tamaño 4)' }
};

function fetchJson(url, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'MonkeysVoice-SC-Encyclopedia/3.0',
        'Accept': 'application/json'
      }
    }, (res) => {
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timeout consultando Star Citizen Wiki')));
  });
}

function normStr(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactStr(s) {
  return normStr(s).replace(/[\s-]+/g, '');
}

function editDist(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const dp = Array.from({ length: m + 1 }, (_, i) => i);
  for (let j = 1; j <= n; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= m; i++) {
      const tmp = dp[i];
      dp[i] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[i], dp[i - 1]);
      prev = tmp;
    }
  }
  return dp[m];
}

// Phonetic Spanish STT corrections for Star Citizen components, weapons, armor & tools
const PHONETIC_FIXES = [
  [/\b(?:ef\s*e?\s*ere|f\s*r)\s*[- ]?(\d{2})\b/gi, 'FR-$1'],
  [/\b(?:v\s*k|be\s*ka|ve\s*ca)\s*[- ]?(00|cero\s*cero)\b/gi, 'VK-00'],
  [/\b(?:x\s*l|equis\s*ele)\s*[- ]?(1|uno)\b/gi, 'XL-1'],
  [/\b(?:t\s*s|te\s*ese)\s*[- ]?(2|dos)\b/gi, 'TS-2'],
  [/\b(?:j\s*s|jota\s*ese)\s*[- ]?(?:trescientos|300)\b/gi, 'JS-300'],
  [/\b(?:j\s*s|jota\s*ese)\s*[- ]?(?:cuatrocientos|400)\b/gi, 'JS-400'],
  [/\b(?:j\s*s|jota\s*ese)\s*[- ]?(?:quinientos|500)\b/gi, 'JS-500'],
  [/\b(?:j\s*s|jota\s*ese)\s*[- ]?(\d{3})\b/gi, 'JS-$1'],
  [/\b(?:p\s*4(?!\s*-\s*ar)|pe\s*cuatro|p\s*cuatro)\b/gi, 'P4-AR'],
  [/\b(?:p\s*6(?!\s*-\s*lr)|pe\s*seis|p\s*seis|p\s*seys|pc\s*6|p\s*6\s*l\s*r)\b/gi, 'P6-LR'],
  [/\b(?:p\s*8\s*[- ]?a\s*r|pe\s*ocho\s*a\s*r)\b/gi, 'P8-AR'],
  [/\b(?:p\s*8(?!\s*-\s*(?:sc|ar))|pe\s*ocho|p\s*ocho)\b/gi, 'P8-SC'],
  [/\b(?:b\s*r\s*[- ]?2|be\s*ere\s*dos)\b/gi, 'BR-2'],
  [/\b(?:c\s*q\s*[- ]?7|ce\s*cu\s*siete)\b/gi, 'CQ7'],
  [/\b(?:a\s*0\s*3|a\s*cero\s*tres)\b/gi, 'A03'],
  [/\b(?:s\s*[- ]?38|ese\s*treinta\s*y\s*ocho)\b/gi, 'S-38'],
  [/\b(?:l\s*h\s*[- ]?86)\b/gi, 'LH86'],
  [/\b(?:f\s*s\s*[- ]?9|efe\s*ese\s*nueve|fs\s*nueve)\b/gi, 'FS-9'],
  [/\b(?:f\s*55|efe\s*cincuenta\s*y\s*cinco)\b/gi, 'F55'],
  [/\b(?:s\s*71|ese\s*setenta\s*y\s*uno)\b/gi, 'S71'],
  [/\b(?:c\s*54|ce\s*cincuenta\s*y\s*cuatro)\b/gi, 'C54'],
  [/\b(?:r\s*97|ere\s*noventa\s*y\s*siete)\b/gi, 'R97'],
  [/\b(?:a\s*d\s*([456])\s*b)\b/gi, 'AD$1B'],
  [/\b(?:m\s*([3-8])\s*a)\b/gi, 'M$1A'],
  [/\b(?:c\s*[- ]?788)\b/gi, 'C-788'],
  [/\b(?:a\s*d\s*p|a\s*de\s*pe)\b/gi, 'ADP'],
  [/\b(?:atrision|atrition|atrisión|atrisio)\b/gi, 'Attrition'],
  [/\b(Attrition)\s+(\d)\b/gi, '$1-$2'],
  [/\b(CF)\s*[- ]?(\d{3})\b/gi, '$1-$2'],
  [/\b(?:omniski|omnisky|onmisky|omnieski)\b/gi, 'Omnisky'],
  [/\b(?:revenant|rebenant)\b/gi, 'Revenant'],
  [/\b(?:pulverizer|pulverizador)\b/gi, 'Pulverizer'],
  [/\b(?:killshot|kilshot)\b/gi, 'Killshot'],
  [/\b(?:deadrig|dedrig)\b/gi, 'Deadrig'],
  [/\b(?:ripper|riper)\b/gi, 'Ripper'],
  [/\b(?:skarnov|escarnov)\b/gi, 'Skarnov'],
  [/\b(?:lumin|lumina)\b/gi, 'Lumin'],
  [/\b(?:vendetta|vendeta)\b/gi, 'Vendetta'],
  [/\b(?:novikov|novicof|novicov)\b/gi, 'Novikov'],
  [/\b(?:pembroke|pembrok|pembroque)\b/gi, 'Pembroke'],
  [/\b(?:morozov|morosof|morosov)\b/gi, 'Morozov'],
  [/\b(?:citadel|citadela|ciudadela)\b/gi, 'Citadel'],
  [/\b(?:palatino|palatine)\b/gi, 'Palatino'],
  [/\b(?:geist|gais|gueist)\b/gi, 'Geist'],
  [/\b(?:orc|orco)\s*(?:mk\s*x|mark\s*10)?\b/gi, 'ORC-mkX'],
  [/\b(?:med\s*gun|medgun|pistola\s+medica)\b/gi, 'ParaMed'],
  [/\b(?:multi\s*tool|multitool|multiherramienta)\b/gi, 'Multi-Tool'],
  [/\b(?:hemera|emera)\b/gi, 'Hemera'],
  [/\b(?:palisade|palisada)\b/gi, 'Palisade'],
  [/\b(?:rampart|ranpart)\b/gi, 'Rampart'],
  [/\b(?:parapet|parapeto)\b/gi, 'Parapet'],
  [/\b(?:snowblind|esnobline)\b/gi, 'Snowblind'],
  [/\b(?:crossfield|crosfiel)\b/gi, 'Crossfield'],
  [/\b(?:karna|carna|karma|carne\s+(?:rifle|fusil))\b/gi, 'Karna'],
  [/\b(?:gallant|galant|galante)\b/gi, 'Gallant'],
  [/\b(?:demeco|demeko|de\s+meco)\b/gi, 'Demeco'],
  [/\b(?:custodian|custodio)\b/gi, 'Custodian'],
  [/\b(?:devastator|devastador)\b/gi, 'Devastator'],
  [/\b(?:ravager|ravayer|rabager)\b/gi, 'Ravager'],
  [/\b(?:morozov|morosof|morosov|moroso)\b/gi, 'Morozov'],
  [/\b(?:scalpel|escarpel)\b/gi, 'Scalpel'],
  [/\b(?:arrowhead|arrowhed)\b/gi, 'Arrowhead'],
  [/\b(?:atzkav|azkav|askav)\b/gi, 'Atzkav'],
  [/\b(?:yubarev|yubaref)\b/gi, 'Yubarev'],
  [/\b(?:arclight|arclait)\b/gi, 'Arclight'],
  [/\b(?:helix|elix|jelix)\b/gi, 'Helix'],
  [/\b(?:hofstede|ofstede|jofstede)\b/gi, 'Hofstede'],
  [/\b(?:rieger|riger)\b/gi, 'Rieger'],
  [/\b(?:lancet|lanset)\b/gi, 'Lancet'],
  [/\b(?:klein|clain)\b/gi, 'Klein'],
  [/\b(?:sabir|zavir)\b/gi, 'Sabir']
];

const SPANISH_STOPWORDS_RE = /\b(?:si|no|hay|existe|existen|tiene|tienen|lo|la|los|las|el|un|una|unos|unas|de|del|al|en|con|por|para|sobre|como|donde|cuando|cuanto|cuantos|cual|cuales|que|quien|dime|decirme|puedes|puede|puedo|quiero|quiere|saber|necesito|necesita|necesitan|requiero|requiere|requieren|crafteo|craftear|crafting|crateo|cratear|canteo|crasteo|grafteo|trasteo|cateo|fracteo|fabricar|crear|construir|armar|receta|recetas|blueprint|blueprints|plano|planos|material|materiales|mineral|minerales|recurso|recursos|ingrediente|ingredientes|favor|ahorita|ahora|ese|esa|eso|este|esta|esto|aqui|alla|componente|componentes|planta|energia|escudo|escudos|motor|cuantico|quantum|refrigerador|cooler|arma|armas|armadura|armaduras|rifle|fusil|pistola|escopeta|francotirador|personaje|nave|naves|stanton|pyro|nyx|nix|porque|me|dijo|se|pueden|puede|crafteable|crafteables|todo|todas|todos|tipo)\b/gi;

const MODEL_CODE_RE = /\b(?:JS-\d{3}|FR-\d{2}|VK-\d{2}|XL-\d|TS-\d|P4-AR|P6-LR|P8-SC|P8-AR|FS-9|F55|BR-2|CQ7|A03|S-38|AD[456]B|M[3-8]A|C-788|CF-\d{3}|Attrition-\d|Omnisky\s*[IVX\d]*|ORC-mkX|ADP|C54|S71|S38|R97|LH86|P4|P6|P8)\b/i;

function normalizeItemQuery(raw) {
  let q = String(raw || '').trim();
  for (const [re, rep] of PHONETIC_FIXES) {
    q = q.replace(re, rep);
  }
  q = q.replace(SPANISH_STOPWORDS_RE, ' ').replace(/\s+/g, ' ').trim();
  return q;
}

function getCandidateQueries(q) {
  const out = [];
  const add = (s) => {
    const v = String(s || '').trim();
    if (v.length >= 2 && !out.some(x => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  const codeMatch = q.match(MODEL_CODE_RE);
  if (codeMatch) add(codeMatch[0]);
  add(q);
  const tokens = q.split(/\s+/).filter(w => w.length >= 2);
  tokens.sort((a, b) => {
    const ad = /[\d-]/.test(a) ? 0 : 1;
    const bd = /[\d-]/.test(b) ? 0 : 1;
    if (ad !== bd) return ad - bd;
    return b.length - a.length;
  });
  for (const tok of tokens.slice(0, 4)) add(tok);
  return out;
}

function classifyBlueprint(bp) {
  const txt = normStr(`${bp.output_name || ''} ${bp.category || ''} ${bp.type || ''} ${bp.output_type || ''}`);
  if (/(armor|armour|helmet|core|arms|legs|undersuit|backpack|exploration\s*suit|stirling|aves\s+|pembroke|novikov|morozov|citadel|palatino|geist|testudo|inquisitor|defiance|adp|orc|macflex|truedef|arden|dustup|calico|lynx|venture)/.test(txt)) {
    return 'armor';
  }
  if (/(power\s*plant|shield\s*generator|quantum\s*drive|cooler|\bjs-\d|\bfr-\d|\bvk-\d|\bxl-\d|\bts-\d|palisade|rampart|parapet|snowblind|avalanche|chill-max|hemera|atlas|crossfield|quadracell|radar|mining\s*laser|helix|hofstede|lancet|klein|iceplunge|quikcool|zerorush|absolutezero|icedive|rapidcool|vaporblock|glacier|polar|tundra|arctic|boreal)/.test(txt)) {
    return 'ship_components';
  }
  if (/(attrition|omnisky|cf-\d|repeater|cannon|gatling|revenant|draugar|distortion|mass\s*driver|turret|missile|torpedo|scattergun|\bad[456]b\b|\bm[3-8]a\b|c-788|buzzsaw|sawbuck|shredder|singe)/.test(txt)) {
    return 'ship_weapons';
  }
  if (/(rifle|smg|lmg|hmg|pistol|shotgun|sniper|launcher|railgun|knife|blade|grenade|vendetta|p4-ar|p6-lr|p8-|fs-9|f55|s71|c54|r97|br-2|cq7|a03|lh86|s-38|s38|karna|gallant|demeco|custodian|devastator|ravager|scalpel|arrowhead|atzkav|yubarev|arclight|salvo|coda|lumin|pulverizer|tripledown|killshot|deadrig|ripper|skarnov|animus|scourge|multi-tool|paramed|maxlift|medgun)/.test(txt)) {
    return 'weapons_fps';
  }
  if (/(vehicle|ship|fighter|rover|bike|hover|ursa|cyclone|pulse|nox|dragonfly|fury|golem|prospector|gladius|arrow|hornet|cutlass|perseus|polaris)/.test(txt)) {
    return 'ships';
  }
  return 'other';
}

function formatBlueprint(bp) {
  const name = String(bp.output_name || bp.name || 'Ítem').trim();
  const ingredients = (Array.isArray(bp.ingredients) ? bp.ingredients : []).map(i => {
    const isScu = i.quantity_scu != null && Number(i.quantity_scu) > 0;
    const qty = isScu ? Number(i.quantity_scu) : (i.quantity != null ? Number(i.quantity) : 1);
    return { name: String(i.name || 'Recurso'), qty, unit: isScu ? 'SCU' : 'unidades' };
  });
  return {
    name,
    normName: normStr(name),
    compactName: compactStr(name),
    category: classifyBlueprint(bp),
    craftTime: String(bp.craft_time_label || ''),
    ingredients
  };
}

function summarizeItem(it) {
  const purchases = (it && it.uex_prices && Array.isArray(it.uex_prices.purchase)) ? it.uex_prices.purchase : [];
  const shops = purchases
    .filter(p => p && Number(p.price_buy) > 0)
    .map(p => {
      const loc = p.starmap_location || {};
      return {
        terminal: String(p.terminal_name || 'Tienda'),
        location: String(loc.name || loc.parent_name || ''),
        system: String(loc.star_system_name || 'Stanton'),
        price: Math.round(Number(p.price_buy) || 0)
      };
    })
    .sort((a, b) => a.price - b.price);

  const bySystem = { Stanton: [], Pyro: [], Nyx: [] };
  for (const s of shops) {
    if (!bySystem[s.system]) bySystem[s.system] = [];
    if (bySystem[s.system].length < 4) bySystem[s.system].push(s);
  }

  return {
    name: String(it.name || 'Ítem'),
    type: String(it.classification_label || it.type_label || it.type || 'Ítem'),
    size: it.size != null ? Number(it.size) : null,
    grade: it.grade ? String(it.grade) : null,
    itemClass: it.class ? String(it.class) : null,
    manufacturer: it.manufacturer && it.manufacturer.name ? String(it.manufacturer.name) : '',
    isCraftable: Boolean(it.is_craftable),
    isLootable: Boolean(it.is_lootable),
    gameVersion: String(it.version || ''),
    shopCount: shops.length,
    cheapest: shops[0] || null,
    bySystem
  };
}

class ScEncyclopediaService {
  constructor() {
    this.cache = new Map();
    this.craftCache = new Map();
    this.shipCache = new Map();
    this.blueprints = [];
    this.bpUpdatedAt = 0;
    this.bpRefreshing = null;
    this.bpTimer = null;
    this._loadBlueprintCache();
  }

  _loadBlueprintCache() {
    try {
      if (fs.existsSync(BP_CACHE_FILE)) {
        const raw = JSON.parse(fs.readFileSync(BP_CACHE_FILE, 'utf8'));
        if (raw && Array.isArray(raw.blueprints) && raw.blueprints.length) {
          this.blueprints = raw.blueprints;
          this.bpUpdatedAt = Number(raw.updatedAt) || 0;
        }
      }
    } catch (_) {}
  }

  _saveBlueprintCache() {
    try {
      fs.writeFileSync(BP_CACHE_FILE, JSON.stringify({
        updatedAt: this.bpUpdatedAt,
        count: this.blueprints.length,
        blueprints: this.blueprints
      }), 'utf8');
    } catch (_) {}
  }

  start() {
    const stale = !this.blueprints.length || (Date.now() - this.bpUpdatedAt) > BP_CATALOG_TTL_MS;
    if (stale) {
      this.refreshBlueprintsCatalog().catch(() => {});
    }
    if (!this.bpTimer) {
      this.bpTimer = setInterval(() => {
        this.refreshBlueprintsCatalog().catch(() => {});
      }, BP_CATALOG_TTL_MS);
    }
  }

  async refreshBlueprintsCatalog() {
    if (this.bpRefreshing) return this.bpRefreshing;
    this.bpRefreshing = (async () => {
      try {
        const all = [];
        let page = 1;
        let lastPage = 1;
        while (page <= lastPage && page <= 40) {
          const res = await fetchJson(`${SCWIKI_BLUEPRINTS}?page[size]=100&page[number]=${page}`, 14000);
          const rows = Array.isArray(res && res.data) ? res.data : [];
          if (!rows.length) break;
          for (const bp of rows) {
            const f = formatBlueprint(bp);
            if (f.ingredients.length) all.push(f);
          }
          const lp = res && res.meta && Number(res.meta.last_page);
          if (lp && lp > lastPage) lastPage = Math.min(lp, 40);
          if (rows.length < 100) break;
          page++;
        }
        if (all.length) {
          this.blueprints = all;
          this.bpUpdatedAt = Date.now();
          this._saveBlueprintCache();
        }
        return { ok: true, count: this.blueprints.length };
      } catch (err) {
        return { ok: false, error: err.message, count: this.blueprints.length };
      } finally {
        this.bpRefreshing = null;
      }
    })();
    return this.bpRefreshing;
  }

  listCraftableCatalog(categoryHint = '') {
    const cat = String(categoryHint || '').toLowerCase().trim();
    const groups = {
      weapons_fps: [],
      armor: [],
      ship_components: [],
      ship_weapons: [],
      ships: [],
      other: []
    };
    for (const bp of this.blueprints) {
      const k = groups[bp.category] ? bp.category : 'other';
      groups[k].push(bp.name);
    }
    const counts = {
      total: this.blueprints.length,
      weapons_fps: groups.weapons_fps.length,
      armor: groups.armor.length,
      ship_components: groups.ship_components.length,
      ship_weapons: groups.ship_weapons.length,
      ships: groups.ships.length,
      other: groups.other.length
    };
    const uniqueList = (k) => {
      const seen = new Set();
      const out = [];
      for (const name of (groups[k] || [])) {
        if (/magazine|battery|ammo|camo/i.test(name)) continue;
        const base = name.replace(/\s+"[^"]+"/g, '').replace(/\s+“[^”]+”/g, '').trim();
        if (!seen.has(base)) { seen.add(base); out.push(base); }
      }
      return out;
    };
    const uLists = {
      weapons_fps: uniqueList('weapons_fps'),
      armor: uniqueList('armor'),
      ship_components: uniqueList('ship_components'),
      ship_weapons: uniqueList('ship_weapons'),
      ships: uniqueList('ships')
    };
    const uniqueCounts = {
      weapons_fps: uLists.weapons_fps.length,
      armor: uLists.armor.length,
      ship_components: uLists.ship_components.length,
      ship_weapons: uLists.ship_weapons.length,
      ships: uLists.ships.length
    };
    const pick = (k) => (uLists[k] || []).slice(0, 12);
    const skipKw = new Set(['main','core','arms','legs','helmet','undersuit','backpack','probe','polar','tundra','arctic','glacier','bracer','salvo','impact','atlas','impulse','rifle','pistol','cannon','repeater','gatling','shotgun','sniper','mining','laser','drake','argo','misc','greycat','behring','klaus','werner']);
    const baseKeywords = new Set();
    for (const bp of this.blueprints) {
      if (/magazine|battery|ammo/i.test(bp.name)) continue;
      const first = bp.normName.replace(/\s+"[^"]+"/g, '').split(/\s+/)[0];
      if (first && first.length >= 4 && !skipKw.has(first)) baseKeywords.add(first);
    }
    return {
      ok: this.blueprints.length > 0,
      counts,
      uniqueCounts,
      category: cat || 'all',
      keywords: [...baseKeywords],
      samples: cat && uLists[cat] ? pick(cat) : {
        weapons_fps: pick('weapons_fps'),
        armor: pick('armor'),
        ship_components: pick('ship_components'),
        ship_weapons: pick('ship_weapons'),
        ships: pick('ships')
      }
    };
  }

  searchBlueprints(opts = {}) {
    const rawQ = String(opts.query || '').trim();
    const rawCat = String(opts.category || '').toLowerCase().trim();
    const category = (!rawCat || rawCat === 'all') ? '' : rawCat;
    const rawMin = String(opts.mineral || '').trim();
    const lim = Math.max(1, Math.min(80, Number(opts.limit) || 30));

    const normOre = (s) => normStr(s).replace(/quantainium/g, 'quantanium');
    const q = normOre(rawQ);
    const qCompact = compactStr(rawQ).replace(/quantainium/g, 'quantanium');
    const minNorm = normOre(rawMin);

    const seenBases = new Set();
    const results = [];

    for (const bp of this.blueprints) {
      if (category && bp.category !== category) continue;

      const ings = Array.isArray(bp.ingredients) ? bp.ingredients : [];
      if (minNorm) {
        const hasMin = ings.some(ing => {
          const n = normOre(ing && ing.name);
          return n && (n.includes(minNorm) || (minNorm.length >= 4 && minNorm.includes(n)));
        });
        if (!hasMin) continue;
      }

      if (q) {
        const nameHit = bp.normName.includes(q) || (qCompact && bp.compactName.includes(qCompact));
        const ingHit = ings.some(ing => normOre(ing && ing.name).includes(q));
        if (!nameHit && !ingHit) continue;
      } else {
        if (category !== 'other' && /magazine|battery|ammo/i.test(bp.name)) continue;
        const base = bp.name.replace(/\s+"[^"]+"/g, '').replace(/\s+“[^”]+”/g, '').trim().toLowerCase();
        if (seenBases.has(base)) continue;
        seenBases.add(base);
      }

      results.push({
        name: bp.name,
        category: bp.category,
        craftTime: bp.craftTime || '',
        ingredients: ings
      });
    }

    results.sort((a, b) => {
      const an = normStr(a.name);
      const bn = normStr(b.name);
      if (q) {
        const aExact = an === q ? 0 : (an.startsWith(q) ? 1 : (an.includes(q) ? 2 : 3));
        const bExact = bn === q ? 0 : (bn.startsWith(q) ? 1 : (bn.includes(q) ? 2 : 3));
        if (aExact !== bExact) return aExact - bExact;
      }
      const aQuote = /["“]/.test(a.name) ? 1 : 0;
      const bQuote = /["“]/.test(b.name) ? 1 : 0;
      if (aQuote !== bQuote) return aQuote - bQuote;
      return a.name.length - b.name.length;
    });

    return {
      ok: true,
      total: this.blueprints.length,
      totalMatched: results.length,
      updatedAt: this.bpUpdatedAt,
      items: results.slice(0, lim)
    };
  }

  _searchLocalBlueprints(candidates) {
    if (!this.blueprints.length) return null;
    for (const cand of candidates) {
      const nCand = normStr(cand);
      const cCand = compactStr(cand);
      if (!cCand || cCand.length < 2) continue;

      // Rank helper: prefer base item over Magazine/Ammo/Battery/painted variants unless requested
      const rankBp = (a, b) => {
        const aPen = /magazine|battery|ammo/i.test(a.name) ? 2 : (/["“]/.test(a.name) ? 1 : 0);
        const bPen = /magazine|battery|ammo/i.test(b.name) ? 2 : (/["“]/.test(b.name) ? 1 : 0);
        if (aPen !== bPen) return aPen - bPen;
        return a.name.length - b.name.length;
      };

      // 1. Exact compact match
      let hit = this.blueprints.find(b => b.compactName === cCand || b.normName === nCand);
      if (hit) return hit;

      // 2. Prefix / starts-with match (e.g. "P6-LR" matches "P6-LR Sniper Rifle", "P4-AR" matches "P4-AR Rifle")
      const starts = this.blueprints.filter(b => b.normName.startsWith(nCand) || b.compactName.startsWith(cCand));
      if (starts.length) {
        starts.sort(rankBp);
        return starts[0];
      }

      // 3. Contains match (prefer base item, not magazines or camo variants)
      const contains = this.blueprints.filter(b => b.normName.includes(nCand) || b.compactName.includes(cCand));
      if (contains.length) {
        contains.sort(rankBp);
        return contains[0];
      }

      // 4. Token overlap + fuzzy Levenshtein match for Spanish STT misspellings
      const qToks = nCand.split(/\s+/).filter(w => w.length >= 2);
      if (qToks.length) {
        let best = null, bestScore = 0;
        for (const bp of this.blueprints) {
          const bToks = bp.normName.split(/[\s-]+/).filter(w => w.length >= 2);
          let score = 0;
          for (const qt of qToks) {
            if (bToks.includes(qt)) score += 3;
            else if (bToks.some(bt => bt.startsWith(qt) || (qt.length >= 4 && bt.includes(qt)))) score += 2;
            else if (qt.length >= 5 && bToks.some(bt => bt.length >= 5 && editDist(qt, bt) <= (qt.length >= 7 ? 2 : 1))) score += 1.5;
          }
          if (score > bestScore) {
            bestScore = score;
            best = bp;
          }
        }
        if (best && bestScore >= 1.5) return best;
      }
    }
    return null;
  }

  async lookupShip(rawShipName) {
    let q = String(rawShipName || '').trim().replace(MFG_PREFIX_RE, '').trim();
    if (!q || q.length < 2) return { ok: false, error: 'Dime el nombre de la nave o súbete al asiento de piloto.' };
    const key = q.toLowerCase();
    const hit = this.shipCache.get(key);
    if (hit && (Date.now() - hit.ts) < CACHE_TTL_MS) return hit.data;

    try {
      let res = await fetchJson(`${SCWIKI_VEHICLES}?filter[name]=${encodeURIComponent(q)}&include=components&page[size]=6`);
      let list = Array.isArray(res && res.data) ? res.data : [];
      if (!list.length && q.includes(' ')) {
        const tok = q.split(/\s+/).filter(w => w.length >= 3).sort((a, b) => b.length - a.length)[0];
        if (tok) {
          const fb = await fetchJson(`${SCWIKI_VEHICLES}?filter[name]=${encodeURIComponent(tok)}&include=components&page[size]=6`);
          if (fb && Array.isArray(fb.data)) list = fb.data;
        }
      }
      if (!list.length) return { ok: false, notFound: true, query: q };

      const qLow = q.toLowerCase();
      list.sort((a, b) => {
        const an = String(a.name || '').toLowerCase();
        const bn = String(b.name || '').toLowerCase();
        const as = an === qLow ? 0 : (an.includes(qLow) ? 1 : 2);
        const bs = bn === qLow ? 0 : (bn.includes(qLow) ? 1 : 2);
        return as - bs;
      });

      const v = list[0];
      const comps = Array.isArray(v.components) ? v.components : [];
      const extract = (typeKey) => {
        const matches = comps.filter(c => c && c.type === typeKey);
        if (!matches.length) return null;
        return matches.map(c => {
          const sz = Number(c.size || c.component_size) || null;
          const cnt = (Number(c.mounts) || 1) * (Number(c.quantity) || 1);
          const rec = (sz && BEST_BY_SIZE[typeKey] && BEST_BY_SIZE[typeKey][sz]) || null;
          return {
            name: String(c.name || ''),
            size: sz,
            count: cnt,
            recommended: rec,
            recommendedPrimary: rec ? rec.split(/\s+o\s+/i)[0].trim() : null
          };
        });
      };

      const payload = {
        ok: true,
        name: String(v.name || q),
        manufacturer: v.manufacturer && v.manufacturer.name ? String(v.manufacturer.name) : '',
        role: v.foci && v.foci[0] && v.foci[0].en_EN ? String(v.foci[0].en_EN) : '',
        cargo: Number(v.cargo_capacity) || 0,
        crew: v.crew ? { min: Number(v.crew.min) || 1, max: Number(v.crew.max) || Number(v.crew.min) || 1 } : null,
        length: (v.dimension && Number(v.dimension.length)) || Number(v.length) || null,
        beam: (v.dimension && Number(v.dimension.width)) || Number(v.beam) || null,
        mass: Number(v.mass) || null,
        scmSpeed: (v.speed && Number(v.speed.scm)) || null,
        maxSpeed: (v.speed && Number(v.speed.max)) || null,
        shieldHp: Number(v.shield_hp) || null,
        hullHp: Number(v.health) || null,
        components: {
          power_plants: extract('power_plants'),
          shield_generators: extract('shield_generators'),
          quantum_drives: extract('quantum_drives'),
          coolers: extract('coolers'),
          weapons: extract('weapons'),
          turrets: extract('turrets'),
          missiles: extract('missiles'),
          radar: extract('radar')
        }
      };

      this.shipCache.set(key, { ts: Date.now(), data: payload });
      return payload;
    } catch (err) {
      return { ok: false, error: err.message, query: q };
    }
  }

  async lookupCrafting(rawQuery) {
    const q = normalizeItemQuery(rawQuery);
    if (!q || q.length < 2) return { ok: false, error: 'Dime qué ítem, arma, armadura o componente quieres craftear.' };
    const key = q.toLowerCase();
    const hit = this.craftCache.get(key);
    if (hit && (Date.now() - hit.ts) < CACHE_TTL_MS) return hit.data;

    const candidates = getCandidateQueries(q);

    // 1. Instant local search across the ENTIRE synced blueprints catalog (all weapons, armor, ship components & vehicles!)
    if (!this.blueprints.length && this.bpRefreshing) {
      try { await this.bpRefreshing; } catch (_) {}
    }
    const localHit = this._searchLocalBlueprints(candidates);
    if (localHit) {
      const payload = {
        ok: true,
        name: localHit.name,
        category: localHit.category,
        craftTime: localHit.craftTime,
        ingredients: localHit.ingredients
      };
      this.craftCache.set(key, { ts: Date.now(), data: payload });
      return payload;
    }

    // 2. Fallback live query to Star Citizen Wiki API
    try {
      let list = [];
      let usedQ = q;
      for (const cand of candidates) {
        const res = await fetchJson(`${SCWIKI_BLUEPRINTS}?filter[query]=${encodeURIComponent(cand)}&page[size]=6`);
        if (res && Array.isArray(res.data) && res.data.length) {
          list = res.data;
          usedQ = cand;
          break;
        }
      }
      if (!list.length) return { ok: false, notFound: true, query: q };
      const qLow = usedQ.toLowerCase();
      list.sort((a, b) => {
        const an = String(a.output_name || '').toLowerCase();
        const bn = String(b.output_name || '').toLowerCase();
        const as = an === qLow ? 0 : (an.includes(qLow) ? 1 : 2);
        const bs = bn === qLow ? 0 : (bn.includes(qLow) ? 1 : 2);
        return as - bs;
      });
      const f = formatBlueprint(list[0]);
      const payload = {
        ok: true,
        name: f.name,
        category: f.category,
        craftTime: f.craftTime,
        ingredients: f.ingredients
      };
      this.craftCache.set(key, { ts: Date.now(), data: payload });
      return payload;
    } catch (err) {
      return { ok: false, error: err.message, query: q };
    }
  }

  async lookupItem(rawQuery, systemFilter = '') {
    const q = normalizeItemQuery(rawQuery);
    if (!q || q.length < 2) {
      return { ok: false, error: 'Dime el nombre del componente, arma o armadura.' };
    }
    const cacheKey = q.toLowerCase();
    const hit = this.cache.get(cacheKey);
    if (hit && (Date.now() - hit.ts) < CACHE_TTL_MS) {
      return { ...hit.data, systemFilter };
    }

    try {
      const candidates = getCandidateQueries(q);
      let list = [];
      let usedQ = q;
      for (const cand of candidates) {
        const res = await fetchJson(`${SCWIKI_ITEMS}?filter[query]=${encodeURIComponent(cand)}&page[size]=8`);
        if (res && Array.isArray(res.data) && res.data.length) {
          list = res.data;
          usedQ = cand;
          break;
        }
      }

      if (!list.length) {
        return { ok: false, notFound: true, query: q, items: [] };
      }

      const items = list.map(summarizeItem);
      const qLow = usedQ.toLowerCase();
      items.sort((a, b) => {
        const aExact = a.name.toLowerCase() === qLow ? 0 : (a.name.toLowerCase().includes(qLow) ? 1 : 2);
        const bExact = b.name.toLowerCase() === qLow ? 0 : (b.name.toLowerCase().includes(qLow) ? 1 : 2);
        if (aExact !== bExact) return aExact - bExact;
        return (b.shopCount > 0 ? 1 : 0) - (a.shopCount > 0 ? 1 : 0);
      });

      const payload = {
        ok: true,
        source: 'Star Citizen Wiki + UEX Live',
        query: q,
        best: items[0],
        items: items.slice(0, 5)
      };

      this.cache.set(cacheKey, { ts: Date.now(), data: payload });
      if (this.cache.size > 150) {
        const firstKey = this.cache.keys().next().value;
        this.cache.delete(firstKey);
      }
      return { ...payload, systemFilter };
    } catch (err) {
      return { ok: false, error: `No pude consultar la enciclopedia (${err.message}).`, query: q };
    }
  }
}

module.exports = { ScEncyclopediaService };
