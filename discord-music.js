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
    this.config = { discordToken: '', discordUserId: '', discordChannelId: '' };
    this.state = {
      available: Boolean(Discord && Voice && ffmpegPath),
      connected: false,
      botTag: null,
      guilds: [],
      inChannel: false,
      channelName: null,
      nowPlaying: null,
      queueLength: 0,
      paused: false,
      volume: 65,
      error: loadError || null
    };
  }

  emitStatus() {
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

  findTargetVoiceChannel(explicitChannel) {
    if (explicitChannel) return { channel: explicitChannel, reason: null };
    if (!this.client || !this.state.connected) return { channel: null, reason: 'not_connected' };

    // 1. Explicit channel ID if user configured one
    if (this.config.discordChannelId) {
      const ch = this.client.channels.cache.get(this.config.discordChannelId);
      if (ch && ch.isVoiceBased && ch.isVoiceBased()) return { channel: ch, reason: null };
    }

    const myId = this.client.user ? this.client.user.id : '';
    const wantedUser = (this.config.discordUserId || '').toLowerCase();
    let totalVoiceChannels = 0;
    let visibleVoiceChannels = 0;

    // 2. Match configured Discord user ID or username first
    for (const guild of this.client.guilds.cache.values()) {
      const me = guild.members.me;
      for (const ch of guild.channels.cache.values()) {
        if (!ch.isVoiceBased || !ch.isVoiceBased()) continue;
        totalVoiceChannels++;
        const perms = me ? ch.permissionsFor(me) : null;
        if (perms && perms.has('ViewChannel')) visibleVoiceChannels++;
      }
      if (wantedUser) {
        for (const vs of guild.voiceStates.cache.values()) {
          if (!vs.channel || vs.id === myId) continue;
          if (vs.member && vs.member.user && vs.member.user.bot) continue;
          const uname = (vs.member && vs.member.user ? vs.member.user.username : '').toLowerCase();
          const dname = (vs.member && vs.member.displayName ? vs.member.displayName : '').toLowerCase();
          if (vs.id === this.config.discordUserId || uname === wantedUser || dname.includes(wantedUser)) {
            return { channel: vs.channel, reason: null };
          }
        }
      }
    }

    // 3. Auto-detect: any voice channel in any guild with a human currently inside (even if member wasn't cached!)
    for (const guild of this.client.guilds.cache.values()) {
      for (const vs of guild.voiceStates.cache.values()) {
        if (!vs.channel || vs.id === myId) continue;
        if (vs.member && vs.member.user && vs.member.user.bot) continue;
        return { channel: vs.channel, reason: null };
      }
      for (const ch of guild.channels.cache.values()) {
        if (!ch.isVoiceBased || !ch.isVoiceBased()) continue;
        if (ch.members && ch.members.some(m => m.id !== myId && !(m.user && m.user.bot))) {
          return { channel: ch, reason: null };
        }
      }
    }

    if (totalVoiceChannels > 0 && visibleVoiceChannels === 0) {
      return { channel: null, reason: 'no_view_permission' };
    }
    return { channel: null, reason: 'no_user_in_voice' };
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

  async ensureConnection(channel) {
    const { joinVoiceChannel, createAudioPlayer, AudioPlayerStatus, VoiceConnectionStatus, entersState } = Voice;
    const me = channel.guild && channel.guild.members ? channel.guild.members.me : null;
    if (me) {
      const perms = channel.permissionsFor(me);
      if (perms && (!perms.has('ViewChannel') || !perms.has('Connect') || !perms.has('Speak'))) {
        return {
          ok: false,
          error: `Al bot le faltan permisos en "${channel.name}". Activa Ver canales, Conectar y Hablar en su rol (como Jockie Music).`
        };
      }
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

    const needJoin = !this.connection ||
      this.connection.state.status === VoiceConnectionStatus.Destroyed ||
      this.connection.joinConfig.channelId !== channel.id;

    if (needJoin) {
      if (this.connection) { try { this.connection.destroy(); } catch (_) {} }
      this.connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: channel.guild.id,
        adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: false
      });
      this.connection.subscribe(this.player);
      this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
          await Promise.race([
            entersState(this.connection, VoiceConnectionStatus.Signalling, 5000),
            entersState(this.connection, VoiceConnectionStatus.Connecting, 5000)
          ]);
        } catch (_) {
          this.leave();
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

  async play(query, explicitChannel = null) {
    if (!this.state.available) return { ok: false, error: 'Faltan paquetes de Discord en el PC.' };
    if (!this.state.connected) return { ok: false, error: 'Falta conectar el Bot Token de Discord en el botón Discord Bot.' };

    const target = this.findTargetVoiceChannel(explicitChannel);
    if (!target.channel) {
      if (target.reason === 'no_view_permission') {
        return {
          ok: false,
          error: 'Tu bot mockeymusic no tiene permiso para ver tus canales de voz en Discord. Dale el mismo rol de Jockie Music o activa Ver canales, Conectar y Hablar en su rol.'
        };
      }
      return { ok: false, error: 'Entra primero a un canal de voz en tu servidor de Discord para que el bot se una contigo.' };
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
