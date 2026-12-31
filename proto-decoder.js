// Pure-JS Protocol Buffers decoder for sc.game.telemetry.v1.TelemetryStreamResponse
// Generated directly from CIG official cig-oss/starcitizen-sdk api.proto & types.proto

'use strict';

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
    this.len = buf.length;
  }
  eof() { return this.pos >= this.len; }
  varintBig() {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.len) {
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 64n) throw new Error('Varint overflow');
    }
    throw new Error('Unexpected EOF in varint');
  }
  varint() { return Number(this.varintBig()); }
  bool() { return this.varintBig() !== 0n; }
  float() {
    const v = this.buf.readFloatLE(this.pos);
    this.pos += 4;
    return v;
  }
  double() {
    const v = this.buf.readDoubleLE(this.pos);
    this.pos += 8;
    return v;
  }
  bytes() {
    const l = this.varint();
    const slice = this.buf.subarray(this.pos, this.pos + l);
    this.pos += l;
    return slice;
  }
  string() { return this.bytes().toString('utf8'); }
  skip(wireType) {
    if (wireType === 0) { this.varintBig(); }
    else if (wireType === 1) { this.pos += 8; }
    else if (wireType === 2) { const l = this.varint(); this.pos += l; }
    else if (wireType === 5) { this.pos += 4; }
    else throw new Error('Unsupported wireType ' + wireType);
  }
  readTag() {
    const tag = this.varint();
    return [tag >>> 3, tag & 7];
  }
}

function decodeAvailability(buf) {
  const r = new Reader(buf);
  const out = { enabled: false, active: false };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.enabled = r.bool();
    else if (f === 2) out.active = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeGauge(buf) {
  const r = new Reader(buf);
  const out = { current: 0, max: 0 };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.current = r.float();
    else if (f === 2) out.max = r.float();
    else r.skip(wt);
  }
  return out;
}

function decodeLocationName(buf) {
  const r = new Reader(buf);
  const out = { id: '', display_name: '' };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.id = r.string();
    else if (f === 2) out.display_name = r.string();
    else r.skip(wt);
  }
  return out;
}

function decodeFrameHeader(buf) {
  const r = new Reader(buf);
  const out = { sequence: 0, game_time_unix_ms: 0 };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.sequence = Number(r.varintBig());
    else if (f === 2) out.game_time_unix_ms = Number(r.varintBig());
    else r.skip(wt);
  }
  return out;
}

function decodeDoorState(buf) {
  const r = new Reader(buf);
  const out = { open_state: 0, lock_state: 0 };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.open_state = r.varint();
    else if (f === 2) out.lock_state = r.varint();
    else r.skip(wt);
  }
  return out;
}

function decodeAnnunciator(buf) {
  const r = new Reader(buf);
  const out = { pwr: 0, wpn: 0, thr: 0, shld: 0, cool: 0, qdrv: 0, radr: 0, prox: 0, hit: 0, misl: 0 };
  const keys = ['', 'pwr', 'wpn', 'thr', 'shld', 'cool', 'qdrv', 'radr', 'prox', 'hit', 'misl'];
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f >= 1 && f <= 10) out[keys[f]] = r.varint();
    else r.skip(wt);
  }
  return out;
}

function decodePowerState(buf) {
  const r = new Reader(buf);
  const out = {
    powerplants: false, engines: false, weapons: false, coolers: false,
    life_support: false, gravity_generators: false, sensors: false,
    shield_generators: false, shield_emitters: false
  };
  const keys = [
    '', 'powerplants', 'engines', 'weapons', 'coolers',
    'life_support', 'gravity_generators', 'sensors',
    'shield_generators', 'shield_emitters'
  ];
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f >= 1 && f <= 9) out[keys[f]] = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeShields(buf) {
  const r = new Reader(buf);
  const out = { level: 0, faces: [] };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.level = r.float();
    else if (f === 2 && wt === 2) {
      const packed = r.bytes();
      for (let off = 0; off + 4 <= packed.length; off += 4) {
        out.faces.push(packed.readFloatLE(off));
      }
    } else if (f === 2 && wt === 5) {
      out.faces.push(r.float());
    } else r.skip(wt);
  }
  return out;
}

function decodeMasterMode(buf) {
  const r = new Reader(buf);
  const out = { mode: 0, spooled: false };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.mode = r.varint();
    else if (f === 2) out.spooled = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeQuantumTravel(buf) {
  const r = new Reader(buf);
  const out = { state: 0, spool_ratio: 0, calibration_ratio: 0, destination: null, eta_seconds: null, remaining_distance_m: null };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.state = r.varint();
    else if (f === 2) out.spool_ratio = r.float();
    else if (f === 3) out.calibration_ratio = r.float();
    else if (f === 4) out.destination = decodeLocationName(r.bytes());
    else if (f === 5) out.eta_seconds = r.float();
    else if (f === 6) out.remaining_distance_m = r.double();
    else r.skip(wt);
  }
  return out;
}

function decodeBoost(buf) {
  const r = new Reader(buf);
  const out = { engaged: false, output: 0, reserves: 0, critical: false };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.engaged = r.bool();
    else if (f === 2) out.output = r.float();
    else if (f === 3) out.reserves = r.float();
    else if (f === 4) out.critical = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeFlightInstruments(buf) {
  const r = new Reader(buf);
  const out = {
    speed: 0, hydrogen_fuel: 0, quantum_fuel: null, g_meter: null,
    boost: null, altitude: null, radar_altitude: 0,
    vertical_speed_indicator: 0, atmospheric_density: 0, heading: 0
  };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.speed = r.float();
    else if (f === 2) out.hydrogen_fuel = r.float();
    else if (f === 3) out.quantum_fuel = r.float();
    else if (f === 4) out.g_meter = decodeGauge(r.bytes());
    else if (f === 5) out.boost = decodeBoost(r.bytes());
    else if (f === 6) out.altitude = r.float();
    else if (f === 7) out.radar_altitude = r.float();
    else if (f === 8) out.vertical_speed_indicator = r.float();
    else if (f === 9) out.atmospheric_density = r.float();
    else if (f === 10) out.heading = r.float();
    else r.skip(wt);
  }
  return out;
}

function decodeFlightState(buf) {
  const r = new Reader(buf);
  const out = { is_landed: false, gear: null, vtol: null, transformation: null };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.is_landed = r.bool();
    else if (f === 2) out.gear = r.varint();
    else if (f === 3) out.vtol = r.varint();
    else if (f === 4) out.transformation = r.varint();
    else r.skip(wt);
  }
  return out;
}

function decodeFlightSettings(buf) {
  const r = new Reader(buf);
  const out = {};
  const availFields = {
    1: 'ifcs_coupled', 2: 'ifcs_esp', 3: 'ifcs_gravity_compensation',
    4: 'ifcs_g_safe', 5: 'ifcs_cruise_mode', 7: 'ifcs_speed_limiter',
    8: 'ifcs_proximity_assist', 9: 'ifcs_proximity_assist_landing',
    10: 'ifcs_stability', 11: 'ifcs_core', 16: 'ifcs_wind_compensation',
    18: 'ifcs_command_behaviour'
  };
  const boolFields = {
    6: 'ifcs_spacebreak_enables_boost', 12: 'advanced_hud_enabled_scm',
    13: 'advanced_hud_enabled_nav', 14: 'advanced_hud_labels',
    15: 'course_prediction', 17: 'ifcs_g_safe_disabled_by_boost',
    19: 'flight_light_amplification'
  };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (availFields[f]) out[availFields[f]] = decodeAvailability(r.bytes());
    else if (boolFields[f]) out[boolFields[f]] = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeVehicleFlight(buf) {
  const r = new Reader(buf);
  const out = { state: null, settings: null, instruments: null };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.state = decodeFlightState(r.bytes());
    else if (f === 2) out.settings = decodeFlightSettings(r.bytes());
    else if (f === 3) out.instruments = decodeFlightInstruments(r.bytes());
    else r.skip(wt);
  }
  return out;
}

function decodeVehicleState(buf) {
  const r = new Reader(buf);
  const out = {
    name: '', class_name: '', manufacturer: '', type: 0, lights_enabled: false,
    doors: null, annunciators: null, flight: null, power: null,
    shields: null, health: null, master_mode: null, quantum_travel: null
  };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.name = r.string();
    else if (f === 2) out.class_name = r.string();
    else if (f === 3) out.manufacturer = r.string();
    else if (f === 4) out.type = r.varint();
    else if (f === 5) out.lights_enabled = r.bool();
    else if (f === 6) out.doors = decodeDoorState(r.bytes());
    else if (f === 7) out.annunciators = decodeAnnunciator(r.bytes());
    else if (f === 8) out.flight = decodeVehicleFlight(r.bytes());
    else if (f === 9) out.power = decodePowerState(r.bytes());
    else if (f === 10) out.shields = decodeShields(r.bytes());
    else if (f === 11) out.health = r.float();
    else if (f === 12) out.master_mode = decodeMasterMode(r.bytes());
    else if (f === 13) out.quantum_travel = decodeQuantumTravel(r.bytes());
    else r.skip(wt);
  }
  return out;
}

function decodeVehicleFrame(buf) {
  const r = new Reader(buf);
  const out = { state: null };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 2) out.state = decodeVehicleState(r.bytes());
    else r.skip(wt);
  }
  return out;
}

function decodeWeaponsSettings(buf) {
  const r = new Reader(buf);
  const out = {
    fallback_convergence_distance: false, magnified_ui: false, precision_lines: false,
    staggered_fire: false, use_lag_pips: false, use_single_pips: false,
    use_fading_pips: false, gimbals_locked: false
  };
  const keys = [
    '', 'fallback_convergence_distance', 'magnified_ui', 'precision_lines',
    'staggered_fire', 'use_lag_pips', 'use_single_pips', 'use_fading_pips', 'gimbals_locked'
  ];
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f >= 1 && f <= 8) out[keys[f]] = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeWeaponState(buf) {
  const r = new Reader(buf);
  const out = { name: '', is_powered: false, ready_to_fire: false, contained_in_preset: false };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.name = r.string();
    else if (f === 2) out.is_powered = r.bool();
    else if (f === 3) out.ready_to_fire = r.bool();
    else if (f === 4) out.contained_in_preset = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeCountermeasures(buf) {
  const r = new Reader(buf);
  const out = { type: 0, amount: 0 };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.type = r.varint();
    else if (f === 2) out.amount = r.varint();
    else r.skip(wt);
  }
  return out;
}

function decodeWeaponsFrame(buf) {
  const r = new Reader(buf);
  const out = { settings: null, preset_index: 0, preset_name: '', weapons: [], countermeasures: [] };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.settings = decodeWeaponsSettings(r.bytes());
    else if (f === 2) out.preset_index = r.varint();
    else if (f === 3) out.preset_name = r.string();
    else if (f === 4) out.weapons.push(decodeWeaponState(r.bytes()));
    else if (f === 5) out.countermeasures.push(decodeCountermeasures(r.bytes()));
    else r.skip(wt);
  }
  return out;
}

function decodeActorVitals(buf) {
  const r = new Reader(buf);
  const out = {
    health: null, oxygen: null, hunger: null, thirst: null, body_temperature: null,
    heart_rate: 0, gravity: 0, pressure: 0, intoxication_level: 0
  };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.health = decodeGauge(r.bytes());
    else if (f === 2) out.oxygen = decodeGauge(r.bytes());
    else if (f === 3) out.hunger = decodeGauge(r.bytes());
    else if (f === 4) out.thirst = decodeGauge(r.bytes());
    else if (f === 5) out.body_temperature = decodeGauge(r.bytes());
    else if (f === 7) out.heart_rate = r.float();
    else if (f === 8) out.gravity = r.float();
    else if (f === 9) out.pressure = r.float();
    else if (f === 10) out.intoxication_level = r.varint();
    else r.skip(wt);
  }
  return out;
}

function decodeActorLocation(buf) {
  const r = new Reader(buf);
  const out = { hierarchy: [], jurisdiction: null, armistice_zone: false };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.hierarchy.push(decodeLocationName(r.bytes()));
    else if (f === 2) out.jurisdiction = decodeLocationName(r.bytes());
    else if (f === 3) out.armistice_zone = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeContractObjective(buf) {
  const r = new Reader(buf);
  let text = '';
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) text = r.string();
    else r.skip(wt);
  }
  return { text };
}

function decodeContractDetails(buf) {
  const r = new Reader(buf);
  const out = {
    contract_id: '', title: '', giver_name: '',
    current_objective: null, objectives_completed: 0, objectives_total: 0, ends_at_unix_ms: null
  };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.contract_id = r.string();
    else if (f === 2) out.title = r.string();
    else if (f === 3) out.giver_name = r.string();
    else if (f === 4) out.current_objective = decodeContractObjective(r.bytes());
    else if (f === 5) out.objectives_completed = r.varint();
    else if (f === 6) out.objectives_total = r.varint();
    else if (f === 7) out.ends_at_unix_ms = Number(r.varintBig());
    else r.skip(wt);
  }
  return out;
}

function decodeActorContract(buf) {
  const r = new Reader(buf);
  const out = { revision: 0, details: null };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.revision = r.varint();
    else if (f === 2) out.details = decodeContractDetails(r.bytes());
    else r.skip(wt);
  }
  return out;
}

function decodeActorState(buf) {
  const r = new Reader(buf);
  const out = {
    locomotion: 0, crew_role: 0, seat_name: '', uec_balance: 0,
    operator_mode: null, location: null, tracked_contract: null,
    crime_stat: 0, player_name: ''
  };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.locomotion = r.varint();
    else if (f === 2) out.crew_role = r.varint();
    else if (f === 3) out.seat_name = r.string();
    else if (f === 4) out.uec_balance = Number(r.varintBig());
    else if (f === 5) out.operator_mode = r.varint();
    else if (f === 6) out.location = decodeActorLocation(r.bytes());
    else if (f === 7) out.tracked_contract = decodeActorContract(r.bytes());
    else if (f === 8) out.crime_stat = r.varint();
    else if (f === 9) out.player_name = r.string();
    else r.skip(wt);
  }
  return out;
}

function decodeActorEnv(buf) {
  const r = new Reader(buf);
  const out = { external_temperature: 0, ambient_radiation_rate: 0, breathable_atmosphere: true };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.external_temperature = r.float();
    else if (f === 2) out.ambient_radiation_rate = r.float();
    else if (f === 3) out.breathable_atmosphere = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeActorFrame(buf) {
  const r = new Reader(buf);
  const out = { vitals: null, state: null, environment: null };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.vitals = decodeActorVitals(r.bytes());
    else if (f === 2) out.state = decodeActorState(r.bytes());
    else if (f === 3) out.environment = decodeActorEnv(r.bytes());
    else r.skip(wt);
  }
  return out;
}

function decodeVideoMemory(buf) {
  const r = new Reader(buf);
  const out = { used_mb: 0, budget_mb: 0 };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.used_mb = r.varint();
    else if (f === 2) out.budget_mb = r.varint();
    else r.skip(wt);
  }
  return out;
}

function decodeNetworkStats(buf) {
  const r = new Reader(buf);
  const out = { ping_ms: 0, packet_loss_percent: 0, bits_per_second_in: 0, bits_per_second_out: 0 };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.ping_ms = r.float();
    else if (f === 2) out.packet_loss_percent = r.float();
    else if (f === 3) out.bits_per_second_in = r.varint();
    else if (f === 4) out.bits_per_second_out = r.varint();
    else r.skip(wt);
  }
  return out;
}

function decodeServerPerf(buf) {
  const r = new Reader(buf);
  const out = { fps: 0, min_frame_time_ms: 0, max_frame_time_ms: 0, hitch_count: 0 };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.fps = r.float();
    else if (f === 2) out.min_frame_time_ms = r.float();
    else if (f === 3) out.max_frame_time_ms = r.float();
    else if (f === 4) out.hitch_count = r.varint();
    else r.skip(wt);
  }
  return out;
}

function decodeGameDebugInfo(buf) {
  const r = new Reader(buf);
  const out = {
    fps: 0, frame_time_ms: 0, main_thread_ms: 0, render_thread_ms: 0,
    gpu_ms: null, vram: null, network: null, server: null,
    universe_time_unix_ms: 0, shard_id: null, shard_name: null
  };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.fps = r.float();
    else if (f === 2) out.frame_time_ms = r.float();
    else if (f === 3) out.main_thread_ms = r.float();
    else if (f === 4) out.render_thread_ms = r.float();
    else if (f === 5) out.gpu_ms = r.float();
    else if (f === 6) out.vram = decodeVideoMemory(r.bytes());
    else if (f === 7) out.network = decodeNetworkStats(r.bytes());
    else if (f === 8) out.server = decodeServerPerf(r.bytes());
    else if (f === 9) out.universe_time_unix_ms = Number(r.varintBig());
    else if (f === 10) out.shard_id = r.string();
    else if (f === 11) out.shard_name = r.string();
    else r.skip(wt);
  }
  return out;
}

function decodeGameFrame(buf) {
  const r = new Reader(buf);
  const out = { state: 0, menu_open: false, game_mode: '', debug: null };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.state = r.varint();
    else if (f === 2) out.menu_open = r.bool();
    else if (f === 3) out.game_mode = r.string();
    else if (f === 5) out.debug = decodeGameDebugInfo(r.bytes());
    else r.skip(wt);
  }
  return out;
}

function decodeEventsFrame(buf) {
  const r = new Reader(buf);
  const events = [];
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) {
      const er = new Reader(r.bytes());
      let type = 0;
      while (!er.eof()) {
        const [ef, ewt] = er.readTag();
        if (ef === 1) type = er.varint();
        else er.skip(ewt);
      }
      if (type) events.push({ type });
    } else r.skip(wt);
  }
  return { events };
}

function decodeForceFeedbackFrame(buf) {
  const r = new Reader(buf);
  const out = { gunfire: 0, stick_shaker: 0 };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 4) out.gunfire = r.float();
    else if (f === 5) out.stick_shaker = r.float();
    else r.skip(wt);
  }
  return out;
}

function decodeTurretFrame(buf) {
  const r = new Reader(buf);
  const out = { light_amplification: false };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.light_amplification = r.bool();
    else r.skip(wt);
  }
  return out;
}

function decodeTriggerableActionsResponse(buf) {
  const r = new Reader(buf);
  const actions = [];
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) {
      const ar = new Reader(r.bytes());
      const item = { action_name: '', category: '', holdable: false };
      while (!ar.eof()) {
        const [af, awt] = ar.readTag();
        if (af === 1) item.action_name = ar.string();
        else if (af === 2) item.category = ar.string();
        else if (af === 3) item.holdable = ar.bool();
        else ar.skip(awt);
      }
      if (item.action_name) actions.push(item);
    } else r.skip(wt);
  }
  return actions;
}

function decodeTelemetryResponse(buf) {
  const r = new Reader(buf);
  const out = { header: null, vehicle: null, weapons: null, events: null, actor: null, force_feedback: null, turret: null, game: null };
  while (!r.eof()) {
    const [f, wt] = r.readTag();
    if (f === 1) out.header = decodeFrameHeader(r.bytes());
    else if (f === 3) out.vehicle = decodeVehicleFrame(r.bytes());
    else if (f === 4) out.weapons = decodeWeaponsFrame(r.bytes());
    else if (f === 5) out.events = decodeEventsFrame(r.bytes());
    else if (f === 6) out.actor = decodeActorFrame(r.bytes());
    else if (f === 7) out.force_feedback = decodeForceFeedbackFrame(r.bytes());
    else if (f === 8) out.turret = decodeTurretFrame(r.bytes());
    else if (f === 9) out.game = decodeGameFrame(r.bytes());
    else r.skip(wt);
  }
  return out;
}

module.exports = { decodeTelemetryResponse, decodeTriggerableActionsResponse };
