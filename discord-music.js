'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

let Discord = null;
let Voice = null;
let ffmpegPath = null;
let loadError = null;

try {
  Discord = require('discord.js');
  Voice = require('@discordjs/voice');
  ffmpegPath = require('ffmpeg-static');
} catch (err) {
  loadError = err.message;
}

const YTDLP_LOCAL = path.join(__dirname, 'yt-dlp.exe');
function getYtdlpBin() {
  return fs.existsSync(YTDLP_LOCAL) ? YTDLP_LOCAL : 'yt-dlp';
}

function normalizeStr(s) {
  return String(s || '')
    .trim()
    .replace(/^@+/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

class DiscordMusicController {
  constructor(onStatusChange) {
    this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};
    this.client = null;
    this.connection = null;
    this.player = null;
    this.currentResource = null;
    this.activeProcs = [];
    this.queue = [];
    this.nowPlaying = null;
    this.paused = false;
    this.volume = 0.65;
    this.resolvedUserId = null;
    this.resolvedUserKey = '';
    this._connLock = Promise.resolve();
    this.config = { discordToken: '', discordUserId: '', discordChannelId: '' };
    this.state = {
      available: Boolean(Discord && Voice && ffmpegPath),
      connected: false,
      botTag: null,
      guilds: [],
      inChannel: false,
      channelName: null,
      followingUser: '',
      nowPlaying: null,
      queueLength: 0,
      paused: false,
      volume: 65,
      error: loadError || null
    };
  }

  emitStatus() {
    this.state.followingUser = this.config.discordUserId || '';
    this.state.nowPlaying = this.nowPlaying ? this.nowPlaying.title : null;
    this.state.queueLength = this.queue.length;
    this.state.paused = this.paused;
    this.state.volume = Math.round(this.volume * 100);
    this.onStatusChange({ ...this.state });
  }

  getStatus() {
    this.emitStatus();
    return { ...this.state };
  }

  killAudioProcs() {
    for (const p of this.activeProcs) {
      try { if (p && !p.killed) p.kill('SIGKILL'); } catch (_) {}
    }
    this.activeProcs = [];
  }

  async destroyClient() {
    this.leave();
    if (this.client) {
      try { await this.client.destroy(); } catch (_) {}
      this.client = null;
    }
    this.state.connected = false;
    this.state.botTag = null;
    this.state.guilds = [];
    this.emitStatus();
  }

  async connect(cfg) {
    this.config = {
      discordToken: String((cfg && cfg.discordToken) || '').trim(),
      discordUserId: String((cfg && cfg.discordUserId) || '').trim(),
      discordChannelId: String((cfg && cfg.discordChannelId) || '').trim()
    };
    this.resolvedUserId = null;
    this.resolvedUserKey = '';
    await this.destroyClient();

    if (!this.state.available) {
      this.state.error = loadError || 'Faltan paquetes de Discord en node_modules.';
      this.emitStatus();
      return this.getStatus();
    }
    if (!this.config.discordToken) {
      this.state.error = null;
      this.emitStatus();
      return this.getStatus();
    }

    const { Client, GatewayIntentBits } = Discord;
    const client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
      ]
    });
    this.client = client;

    client.once('clientReady', () => {
      this.state.connected = true;
      this.state.botTag = client.user ? client.user.tag : 'Monkeys Music';
      this.state.guilds = client.guilds.cache.map(g => g.name);
      this.state.error = null;
      console.log(`[Discord Music] Connected as ${this.state.botTag} in guilds: ${this.state.guilds.join(', ') || '(none yet)'}`);
      this.emitStatus();
    });

    // Optional text commands inside Discord too (!play / !skip / !pause / !stop / !leave)
    client.on('messageCreate', async (msg) => {
      if (!msg || msg.author.bot || !msg.guild) return;
      const txt = (msg.content || '').trim();
      if (/^!(?:play|p)\s+(.+)/i.test(txt)) {
        const q = txt.replace(/^!(?:play|p)\s+/i, '').trim();
        const vc = msg.member && msg.member.voice ? msg.member.voice.channel : null;
        const r = await this.play(q, vc);
        msg.reply(r.ok ? `🎵 ${r.queued ? 'En cola' : 'Reproduciendo'}: **${r.title}**` : `⚠ ${r.error}`).catch(() => {});
      } else if (/^!(?:skip|next)$/i.test(txt)) {
        const r = this.skip();
        msg.reply(r.ok ? '⏭ Pasando a la siguiente canción.' : `⚠ ${r.error}`).catch(() => {});
      } else if (/^!pause$/i.test(txt)) {
        this.pause(); msg.reply('⏸ Música pausada.').catch(() => {});
      } else if (/^!resume$/i.test(txt)) {
        this.resume(); msg.reply('▶ Música reanudada.').catch(() => {});
      } else if (/^!(?:stop|leave|salir)$/i.test(txt)) {
        this.leave(); msg.reply('⏹ Música detenida y desconectado del canal.').catch(() => {});
      }
    });

    client.on('voiceStateUpdate', async (oldState, newState) => {
      try {
        if (!this.config.discordUserId || !this.connection || !this.state.inChannel) return;
        if (!newState || !newState.channelId || oldState.channelId === newState.channelId) return;
        const myId = client.user ? client.user.id : '';
        if (newState.id === myId) return;
        if (this.connection.joinConfig && this.connection.joinConfig.channelId === newState.channelId) return;

        let matched = Boolean(this.resolvedUserId && newState.id === this.resolvedUserId);
        if (!matched) {
          const info = await this.resolveVoiceMember(newState.guild, newState);
          if (info.isBot) return;
          if (this.matchesConfiguredUser(info, this.config.discordUserId) > 0) {
            matched = true;
            this.resolvedUserId = newState.id;
            this.resolvedUserKey = normalizeStr(this.config.discordUserId);
          }
        }
        if (!matched) return;

        const ch = newState.channel || await newState.guild.channels.fetch(newState.channelId).catch(() => null);
        if (!ch || !ch.isVoiceBased || !ch.isVoiceBased()) return;
        if (!this.checkChannelPerms(ch).canJoin) return;

        const res = await this.ensureConnection(ch);
        if (res && res.ok) {
          console.log(`[Discord Music] Auto-follow -> ${ch.guild.name} · ${ch.name}`);
        }
      } catch (_) {}
    });

    client.on('error', (err) => {
      this.state.error = err.message;
      this.emitStatus();
    });

    try {
      await client.login(this.config.discordToken);
    } catch (err) {
      this.state.connected = false;
      this.state.error = 'Token de Discord inválido o faltan permisos/Intents en Developer Portal.';
      this.emitStatus();
    }
    return this.getStatus();
  }

  checkChannelPerms(channel) {
    if (!channel || !channel.guild) {
      return {
        canView: false,
        canConnect: false,
        canSpeak: false,
        canJoin: false,
        missingPerms: ['Ver canales', 'Conectar', 'Hablar']
      };
    }
    const me = channel.guild.members ? channel.guild.members.me : null;
    const perms = me ? channel.permissionsFor(me) : null;
    if (!perms) {
      return {
        canView: true,
        canConnect: true,
        canSpeak: true,
        canJoin: true,
        missingPerms: []
      };
    }
    const canView = perms.has('ViewChannel');
    const canConnect = perms.has('Connect');
    const canSpeak = perms.has('Speak');
    const missingPerms = [];
    if (!canView) missingPerms.push('Ver canales');
    if (!canConnect) missingPerms.push('Conectar');
    if (!canSpeak) missingPerms.push('Hablar');
    return {
      canView,
      canConnect,
      canSpeak,
      canJoin: canView && canConnect && canSpeak,
      missingPerms
    };
  }

  async resolveVoiceMember(guild, vs) {
    let member = vs.member || (guild && guild.members ? guild.members.cache.get(vs.id) : null) || null;
    if ((!member || !member.user) && guild && guild.members) {
      member = await guild.members.fetch(vs.id).catch(() => null);
    }
    let user = (member && member.user) || (this.client ? this.client.users.cache.get(vs.id) : null) || null;
    if (!user && this.client) {
      user = await this.client.users.fetch(vs.id).catch(() => null);
    }
    return {
      id: vs.id,
      member,
      user,
      isBot: Boolean(user && user.bot),
      username: user ? (user.username || '') : '',
      globalName: user && user.globalName ? user.globalName : '',
      nickname: member && member.nickname ? member.nickname : '',
      displayName: (member && member.displayName) || (user && (user.globalName || user.username)) || vs.id
    };
  }

  matchesConfiguredUser(info, rawWanted) {
    const raw = String(rawWanted || '').trim();
    if (!raw || !info) return 0;
    const cleanId = raw.replace(/^<@!?(\d+)>$/, '$1').replace(/^@+/, '').trim();
    if (info.id === cleanId) return 100;
    const w = normalizeStr(raw);
    if (!w) return 0;
    if (this.resolvedUserId && info.id === this.resolvedUserId && this.resolvedUserKey === w) return 95;
    const cands = [
      normalizeStr(info.username),
      normalizeStr(info.globalName),
      normalizeStr(info.nickname),
      normalizeStr(info.displayName)
    ].filter(Boolean);
    if (cands.some(c => c === w)) return 80;
    if (w.length >= 3 && cands.some(c => c.includes(w) || (c.length >= 3 && w.includes(c)))) return 50;
    return 0;
  }

  async listVoiceUsers() {
    if (!this.client || !this.state.connected) {
      return {
        ok: true,
        connected: false,
        botTag: this.state.botTag,
        configuredUser: this.config.discordUserId || '',
        guilds: [],
        users: []
      };
    }

    const myId = this.client.user ? this.client.user.id : '';
    const users = [];

    for (const guild of this.client.guilds.cache.values()) {
      const states = [];
      for (const vs of guild.voiceStates.cache.values()) {
        if (vs.channelId && vs.id !== myId) states.push(vs);
      }
      if (states.length === 0) continue;
      const infos = await Promise.all(states.map(vs => this.resolveVoiceMember(guild, vs)));
      for (let i = 0; i < states.length; i++) {
        const vs = states[i];
        const info = infos[i];
        if (!info || info.isBot) continue;
        const ch = vs.channel || guild.channels.cache.get(vs.channelId) || await guild.channels.fetch(vs.channelId).catch(() => null);
        const isVoice = Boolean(ch && ch.isVoiceBased && ch.isVoiceBased());
        const permInfo = this.checkChannelPerms(isVoice ? ch : null);
        users.push({
          id: info.id,
          username: info.username,
          globalName: info.globalName,
          displayName: info.displayName,
          guildId: guild.id,
          guildName: guild.name,
          channelId: vs.channelId,
          channelName: isVoice ? ch.name : '(Canal privado sin acceso)',
          canJoin: Boolean(isVoice && permInfo.canJoin),
          missingPerms: permInfo.missingPerms,
          isConfigured: this.matchesConfiguredUser(info, this.config.discordUserId) > 0
        });
      }
    }

    return {
      ok: true,
      connected: true,
      botTag: this.state.botTag,
      configuredUser: this.config.discordUserId || '',
      currentChannel: this.state.channelName || null,
      guilds: this.client.guilds.cache.map(g => ({ id: g.id, name: g.name })),
      users
    };
  }

  formatTargetError(target) {
    const d = (target && target.detail) || {};
    switch (target && target.reason) {
      case 'not_connected':
        return 'Falta conectar el Bot Token de Discord en el botón Discord Bot.';
      case 'no_view_permission':
        return `Tu bot ${this.state.botTag || 'de Discord'} no tiene permiso para ver tus canales de voz. Activa Ver canales, Conectar y Hablar en su rol.`;
      case 'channel_no_view':
        return `Te detecté en un canal de voz privado de ${d.guildName}, pero el bot no tiene permiso para verlo. Dale permisos de Ver canales, Conectar y Hablar en ese canal.`;
      case 'channel_missing_perms':
        return `Te detecté en "${d.channelName}", pero al bot le faltan permisos (${(d.missingPerms || []).join(', ')}) en ese canal.`;
      case 'configured_user_not_in_voice':
        return `No te encontré en ningún canal de voz como "${d.wanted}". Entra a tu canal de voz o verifica tu usuario en el botón Discord Bot.`;
      case 'multiple_channels_need_user':
        return `Hay personas en varios canales de voz (${(d.channels || []).join(', ')}). Abre el botón Discord Bot y haz clic en tu usuario para que el bot siempre entre a tu canal.`;
      default:
        return 'Entra primero a un canal de voz en tu servidor de Discord para que el bot se una contigo.';
    }
  }

  async findTargetVoiceChannel(explicitChannel) {
    if (explicitChannel) return { channel: explicitChannel, reason: null };
    if (!this.client || !this.state.connected) return { channel: null, reason: 'not_connected' };

    // 1. Explicit channel ID if user configured one
    if (this.config.discordChannelId) {
      const ch = this.client.channels.cache.get(this.config.discordChannelId) ||
        await this.client.channels.fetch(this.config.discordChannelId).catch(() => null);
      if (ch && ch.isVoiceBased && ch.isVoiceBased()) return { channel: ch, reason: null };
    }

    const resolveFromEntry = async (entry) => {
      const guild = this.client.guilds.cache.get(entry.guildId);
      if (!guild) return { channel: null, reason: 'channel_no_view', detail: entry };
      const ch = guild.channels.cache.get(entry.channelId) || await guild.channels.fetch(entry.channelId).catch(() => null);
      if (!ch || !ch.isVoiceBased || !ch.isVoiceBased()) {
        return { channel: null, reason: 'channel_no_view', detail: entry };
      }
      const permInfo = this.checkChannelPerms(ch);
      if (!permInfo.canJoin) {
        return {
          channel: null,
          reason: 'channel_missing_perms',
          detail: { ...entry, channelName: ch.name, missingPerms: permInfo.missingPerms }
        };
      }
      return { channel: ch, reason: null, matchedUser: entry };
    };

    const listing = await this.listVoiceUsers();

    // 2. Match configured Discord user ID / username / globalName / displayName
    if (this.config.discordUserId) {
      let best = null;
      let bestScore = 0;
      for (const u of listing.users) {
        const score = this.matchesConfiguredUser(u, this.config.discordUserId);
        if (score > bestScore) {
          bestScore = score;
          best = u;
        }
      }
      if (best) {
        this.resolvedUserId = best.id;
        this.resolvedUserKey = normalizeStr(this.config.discordUserId);
        return await resolveFromEntry(best);
      }
      return {
        channel: null,
        reason: 'configured_user_not_in_voice',
        detail: { wanted: this.config.discordUserId }
      };
    }

    // 3. No configured user: only auto-join when there is a single occupied channel
    const channelMap = new Map();
    for (const u of listing.users) {
      if (!channelMap.has(u.channelId)) channelMap.set(u.channelId, u);
    }

    if (channelMap.size === 0) {
      let totalVoiceChannels = 0;
      let visibleVoiceChannels = 0;
      for (const guild of this.client.guilds.cache.values()) {
        const me = guild.members.me;
        for (const ch of guild.channels.cache.values()) {
          if (!ch.isVoiceBased || !ch.isVoiceBased()) continue;
          totalVoiceChannels++;
          const perms = me ? ch.permissionsFor(me) : null;
          if (perms && perms.has('ViewChannel')) visibleVoiceChannels++;
        }
      }
      if (totalVoiceChannels > 0 && visibleVoiceChannels === 0) {
        return { channel: null, reason: 'no_view_permission' };
      }
      return { channel: null, reason: 'no_user_in_voice' };
    }

    if (channelMap.size === 1) {
      const onlyEntry = channelMap.values().next().value;
      return await resolveFromEntry(onlyEntry);
    }

    const distinctNames = Array.from(channelMap.values()).map(u => u.channelName);
    return {
      channel: null,
      reason: 'multiple_channels_need_user',
      detail: { channels: distinctNames }
    };
  }

  resolveTrack(query) {
    return new Promise((resolve) => {
      const isUrl = /^https?:\/\//i.test(query);
      const target = isUrl ? query : `ytsearch1:${query}`;
      const args = [
        '--js-runtimes', `node:${process.execPath}`,
        '--no-playlist',
        '--no-warnings',
        '--print', '%(title)s|||%(webpage_url)s',
        target
      ];
      execFile(getYtdlpBin(), args, { timeout: 25000, windowsHide: true }, (err, stdout, stderr) => {
        if (err) {
          return resolve({ ok: false, error: 'No se pudo buscar esa canción en YouTube. Intenta otro nombre.' });
        }
        const line = String(stdout || '').trim().split(/\r?\n/).find(l => l.includes('|||'));
        if (!line) return resolve({ ok: false, error: 'No encontré resultados para esa búsqueda.' });
        const [title, url] = line.split('|||');
        resolve({ ok: true, title: (title || query).trim(), url: (url || '').trim() });
      });
    });
  }

  ensureConnection(channel) {
    this._connLock = this._connLock.then(
      () => this._ensureConnectionImpl(channel),
      () => this._ensureConnectionImpl(channel)
    );
    return this._connLock;
  }

  async _ensureConnectionImpl(channel) {
    const { joinVoiceChannel, createAudioPlayer, AudioPlayerStatus, VoiceConnectionStatus, entersState } = Voice;
    const permInfo = this.checkChannelPerms(channel);
    if (!permInfo.canJoin) {
      return {
        ok: false,
        error: `Al bot le faltan permisos en "${channel.name}" (${permInfo.missingPerms.join(', ')}).`
      };
    }

    if (!this.player) {
      this.player = createAudioPlayer();
      this.player.on(AudioPlayerStatus.Idle, () => {
        this.killAudioProcs();
        this.nowPlaying = null;
        this.currentResource = null;
        if (this.queue.length > 0) {
          const next = this.queue.shift();
          this.startStream(next);
        } else {
          this.emitStatus();
        }
      });
      this.player.on('error', (err) => {
        console.error('[Discord Music] Player error:', err.message);
        this.killAudioProcs();
        this.nowPlaying = null;
        if (this.queue.length > 0) this.startStream(this.queue.shift());
        else this.emitStatus();
      });
    }

    const sameGuildActive = this.connection &&
      this.connection.state.status !== VoiceConnectionStatus.Destroyed &&
      this.connection.joinConfig.guildId === channel.guild.id;

    if (sameGuildActive &&
        this.connection.joinConfig.channelId === channel.id &&
        this.connection.state.status === VoiceConnectionStatus.Ready) {
      this.connection.subscribe(this.player);
      this.state.inChannel = true;
      this.state.channelName = `${channel.guild.name} · ${channel.name}`;
      this.emitStatus();
      return { ok: true };
    }

    let reused = false;
    if (sameGuildActive) {
      reused = Boolean(this.connection.rejoin({
        channelId: channel.id,
        selfDeaf: true,
        selfMute: false
      }));
      if (!reused) {
        try { this.connection.destroy(); } catch (_) {}
        this.connection = null;
      }
    }

    if (!reused) {
      if (this.connection) { try { this.connection.destroy(); } catch (_) {} }
      const conn = joinVoiceChannel({
        channelId: channel.id,
        guildId: channel.guild.id,
        adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: false
      });
      this.connection = conn;
      conn.subscribe(this.player);
      conn.on(VoiceConnectionStatus.Disconnected, async () => {
        if (this.connection !== conn) return;
        try {
          await Promise.race([
            entersState(conn, VoiceConnectionStatus.Signalling, 5000),
            entersState(conn, VoiceConnectionStatus.Connecting, 5000)
          ]);
        } catch (_) {
          if (this.connection === conn) this.leave();
        }
      });
    }

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 15000);
    } catch (err) {
      console.error('[Discord Music] Failed to reach Ready state:', err.message);
      this.leave();
      return {
        ok: false,
        error: `No pude entrar al canal de voz "${channel.name}". Verifica que el bot tenga permisos de Ver canales, Conectar y Hablar.`
      };
    }

    this.state.inChannel = true;
    this.state.channelName = `${channel.guild.name} · ${channel.name}`;
    this.emitStatus();
    return { ok: true };
  }

  startStream(track) {
    const { createAudioResource, StreamType } = Voice;
    this.killAudioProcs();
    this.nowPlaying = track;
    this.paused = false;

    const ytdlp = spawn(getYtdlpBin(), [
      '--js-runtimes', `node:${process.execPath}`,
      '-f', 'bestaudio/best',
      '--no-playlist',
      '--no-warnings',
      '-o', '-',
      track.url
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

    const ffmpeg = spawn(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error',
      '-i', 'pipe:0',
      '-f', 's16le',
      '-ar', '48000',
      '-ac', '2',
      'pipe:1'
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

    ytdlp.stdout.pipe(ffmpeg.stdin);
    ytdlp.stderr.on('data', (d) => {
      const msg = d.toString().trim();
      if (msg) console.error('[Discord Music yt-dlp]', msg.slice(0, 200));
    });
    ffmpeg.stderr.on('data', (d) => {
      const msg = d.toString().trim();
      if (msg) console.error('[Discord Music ffmpeg]', msg.slice(0, 200));
    });
    ytdlp.on('error', () => {});
    ffmpeg.stdin.on('error', () => {});
    ffmpeg.on('error', () => {});
    this.activeProcs = [ytdlp, ffmpeg];

    const resource = createAudioResource(ffmpeg.stdout, {
      inputType: StreamType.Raw,
      inlineVolume: true
    });
    if (resource.volume) resource.volume.setVolume(this.volume);
    this.currentResource = resource;
    this.player.play(resource);
    this.emitStatus();
  }

  async updateTargetUser(discordUserId) {
    this.config.discordUserId = String(discordUserId || '').trim();
    this.resolvedUserId = null;
    this.resolvedUserKey = '';
    if (this.state.connected && this.state.inChannel && this.config.discordUserId) {
      try {
        const target = await this.findTargetVoiceChannel(null);
        if (target.channel && this.connection && this.connection.joinConfig.channelId !== target.channel.id) {
          await this.ensureConnection(target.channel);
        }
      } catch (_) {}
    }
    this.emitStatus();
    return this.getStatus();
  }

  async followNow() {
    if (!this.state.available) return { ok: false, error: 'Faltan paquetes de Discord en el PC.' };
    if (!this.state.connected) return { ok: false, error: 'Falta conectar el Bot Token de Discord en el botón Discord Bot.' };
    const target = await this.findTargetVoiceChannel(null);
    if (!target.channel) {
      return { ok: false, error: this.formatTargetError(target) };
    }
    const connRes = await this.ensureConnection(target.channel);
    if (!connRes.ok) return connRes;
    return { ok: true, channelName: this.state.channelName };
  }

  async play(query, explicitChannel = null) {
    if (!this.state.available) return { ok: false, error: 'Faltan paquetes de Discord en el PC.' };
    if (!this.state.connected) return { ok: false, error: 'Falta conectar el Bot Token de Discord en el botón Discord Bot.' };

    const target = await this.findTargetVoiceChannel(explicitChannel);
    if (!target.channel) {
      return { ok: false, error: this.formatTargetError(target) };
    }

    const found = await this.resolveTrack(query);
    if (!found.ok) return found;

    const connRes = await this.ensureConnection(target.channel);
    if (!connRes.ok) return connRes;
    const { AudioPlayerStatus } = Voice;
    const isBusy = this.player && (this.player.state.status === AudioPlayerStatus.Playing || this.player.state.status === AudioPlayerStatus.Buffering);
    if (isBusy) {
      this.queue.push(found);
      this.emitStatus();
      return { ok: true, queued: true, title: found.title, channelName: this.state.channelName };
    }
    this.startStream(found);
    return { ok: true, queued: false, title: found.title, channelName: this.state.channelName };
  }

  pause() {
    if (!this.player) return { ok: false, error: 'No hay música reproduciéndose.' };
    this.player.pause(true);
    this.paused = true;
    this.emitStatus();
    return { ok: true };
  }

  resume() {
    if (!this.player) return { ok: false, error: 'No hay música pausada.' };
    this.player.unpause();
    this.paused = false;
    this.emitStatus();
    return { ok: true };
  }

  skip() {
    if (!this.player || (!this.nowPlaying && !this.queue.length)) {
      return { ok: false, error: 'No hay más canciones en cola.' };
    }
    this.killAudioProcs();
    this.player.stop(true);
    return { ok: true };
  }

  stop() {
    this.queue = [];
    this.nowPlaying = null;
    this.paused = false;
    this.killAudioProcs();
    if (this.player) { try { this.player.stop(true); } catch (_) {} }
    this.emitStatus();
    return { ok: true };
  }

  leave() {
    this.stop();
    if (this.connection) {
      try { this.connection.destroy(); } catch (_) {}
      this.connection = null;
    }
    this.state.inChannel = false;
    this.state.channelName = null;
    this.emitStatus();
    return { ok: true };
  }

  setVolume(val) {
    this.volume = Math.max(0.05, Math.min(1.5, Number(val)));
    if (this.currentResource && this.currentResource.volume) {
      this.currentResource.volume.setVolume(this.volume);
    }
    this.emitStatus();
    return { ok: true, volume: Math.round(this.volume * 100) };
  }
}

module.exports = { DiscordMusicController };
