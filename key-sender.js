'use strict';

const { spawn } = require('node:child_process');

// Strict hardware scan-code whitelist for Star Citizen Power Distribution (F5-F8) & Space Brake (X)
// Uses standard Windows SendInput (same method as VoiceAttack / Stream Deck)
const ALLOWED_SCANCODES = {
  F5: 0x3F,         // Weapons power (+1 / Left Alt+F5 -1)
  F6: 0x40,         // Engines power (+1 / Left Alt+F6 -1)
  F7: 0x41,         // Shields power (+1 / Left Alt+F7 -1)
  F8: 0x42,         // Reset power distribution
  SPACEBRAKE: 0x2D, // Space Brake (X)
  TARGET: 0x14,     // Lock / Unlock Target under reticle (T / Left Alt+T)
  PIN1: 0x02,       // Pinned Target 1 (1 / Left Alt+1 to pin)
  PIN2: 0x03,       // Pinned Target 2 (2 / Left Alt+2 to pin)
  PIN3: 0x04,       // Pinned Target 3 (3 / Left Alt+3 to pin)
  PINCLEAR: 0x0B,   // Remove All Pinned Targets (0)
  ATTACKER: 0x05,   // Cycle Attackers (4)
  HOSTILE: 0x06,    // Cycle Hostiles nearest->farthest (5)
  FRIENDLY: 0x07,   // Cycle Friendlies (6)
  ALLTARGETS: 0x08, // Cycle All Targets nearest->farthest (7)
  MISSILE_SALVO: 0x22, // Increase Missile Salvo (G) / Reset to 1 (Left Alt+G)
  EXIT_TURRET: 0x15,   // Exit Remote Turret (Tap Y) / Exit Seat (Hold Y)
  TURRET_Q: 0x10,      // Turret Mouse Mode: VJoy <-> Relative (Q)
  TURRET_E: 0x12,      // Turret Gyro Stabilization Toggle (E)
  TURRET_C: 0x2E,      // Recenter Turret (Hold C)
  TURRET_Z: 0x2C,      // Freelook Toggle (Z)
  TURRET_S: 0x1F,      // Change Turret Position (S)
  DISCORD_STREAM: 0x57, // Discord Toggle Screen Share / Stream (bind Left Alt + F11 in Discord Keybinds)
  SHIP_REPAIR: 0x58,    // Engineering MFD Repair All (bind Left Alt + F12 in Star Citizen Engineering Keybinds)
  DECOY: 0x23,          // Countermeasure Decoy / Flares (H)
  NOISE: 0x24           // Countermeasure Noise / Chaff (J)
};

// Full Windows Virtual-Key table for universal global Push-to-Talk / Toggle hotkeys (EAC-safe GetAsyncKeyState)
const PTT_VK_CODES = {
  NONE: 0,
  MBUTTON: 0x04,
  XBUTTON1: 0x05,
  XBUTTON2: 0x06,
  BACKSPACE: 0x08,
  TAB: 0x09,
  ENTER: 0x0D,
  PAUSE: 0x13,
  CAPS: 0x14,
  SPACE: 0x20,
  PAGEUP: 0x21,
  PAGEDOWN: 0x22,
  END: 0x23,
  HOME: 0x24,
  LEFT: 0x25,
  UP: 0x26,
  RIGHT: 0x27,
  DOWN: 0x28,
  PRINTSCREEN: 0x2C,
  INSERT: 0x2D,
  DELETE: 0x2E,
  NUM0: 0x60, NUM1: 0x61, NUM2: 0x62, NUM3: 0x63, NUM4: 0x64,
  NUM5: 0x65, NUM6: 0x66, NUM7: 0x67, NUM8: 0x68, NUM9: 0x69,
  NUMMUL: 0x6A, NUMADD: 0x6B, NUMSUB: 0x6D, NUMDEC: 0x6E, NUMDIV: 0x6F,
  NUMLOCK: 0x90,
  SCROLL: 0x91,
  LSHIFT: 0xA0, RSHIFT: 0xA1,
  LCTRL: 0xA2, RCTRL: 0xA3,
  LALT: 0xA4, RALT: 0xA5,
  OEM_1: 0xBA,
  OEM_PLUS: 0xBB,
  OEM_COMMA: 0xBC,
  OEM_MINUS: 0xBD,
  OEM_PERIOD: 0xBE,
  OEM_2: 0xBF,
  TILDE: 0xC0,
  OEM_4: 0xDB,
  OEM_5: 0xDC,
  OEM_6: 0xDD,
  OEM_7: 0xDE,
  OEM_102: 0xE2
};
// Digits 0-9, letters A-Z, and F1-F24
for (let d = 0; d <= 9; d++) PTT_VK_CODES[String(d)] = 0x30 + d;
for (let c = 65; c <= 90; c++) PTT_VK_CODES[String.fromCharCode(c)] = c;
for (let f = 1; f <= 24; f++) PTT_VK_CODES['F' + f] = 0x6F + f;

const VK_TO_NAME = {};
for (const [name, vk] of Object.entries(PTT_VK_CODES)) {
  if (vk > 0 && !VK_TO_NAME[vk]) VK_TO_NAME[vk] = name;
}

const FRIENDLY_KEY_LABELS = {
  MBUTTON: 'Ratón Central',
  XBUTTON1: 'Ratón Lateral 1',
  XBUTTON2: 'Ratón Lateral 2',
  CAPS: 'Caps Lock',
  LSHIFT: 'Shift Izq',
  RSHIFT: 'Shift Der',
  LCTRL: 'Ctrl Izq',
  RCTRL: 'Ctrl Der',
  LALT: 'Alt Izq',
  RALT: 'Alt Der',
  SPACE: 'Espacio',
  TILDE: 'Tecla ~ / º / |',
  OEM_1: 'Tecla Ñ / ;',
  OEM_PLUS: 'Tecla +',
  OEM_MINUS: 'Tecla -',
  OEM_COMMA: 'Tecla ,',
  OEM_PERIOD: 'Tecla .',
  OEM_2: 'Tecla /',
  OEM_4: 'Tecla ´ / [',
  OEM_5: 'Tecla } / \\',
  OEM_6: 'Tecla ¿ / ]',
  OEM_7: 'Tecla { / \'',
  OEM_102: 'Tecla < / >',
  NUMADD: 'Numpad +',
  NUMSUB: 'Numpad -',
  NUMMUL: 'Numpad *',
  NUMDIV: 'Numpad /',
  NUMDEC: 'Numpad .'
};

function parseHotkeySpec(raw) {
  const s = String(raw || 'NONE').toUpperCase().trim();
  if (!s || s === 'NONE' || s === '0') return { spec: 'NONE', vk: 0, modMask: 0, label: 'Desactivado' };
  const parts = s.split('+').map(p => p.trim()).filter(Boolean);
  let modMask = 0;
  let mainPart = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const isLast = (i === parts.length - 1);
    if (!isLast && (p === 'CTRL' || p === 'CONTROL')) { modMask |= 1; continue; }
    if (!isLast && (p === 'ALT' || p === 'MENU')) { modMask |= 2; continue; }
    if (!isLast && p === 'SHIFT') { modMask |= 4; continue; }
    mainPart = p;
  }
  if (!mainPart) mainPart = parts[parts.length - 1] || '';
  let vk = 0;
  let canonicalMain = mainPart;
  if (Object.prototype.hasOwnProperty.call(PTT_VK_CODES, mainPart)) {
    vk = PTT_VK_CODES[mainPart];
  } else if (/^VK_(\d{1,3})$/.test(mainPart)) {
    const num = parseInt(mainPart.slice(3), 10);
    if (num >= 4 && num <= 254) {
      vk = num;
      canonicalMain = VK_TO_NAME[num] || `VK_${num}`;
    }
  } else if (/^0X([0-9A-F]{1,2})$/.test(mainPart)) {
    const num = parseInt(mainPart, 16);
    if (num >= 4 && num <= 254) {
      vk = num;
      canonicalMain = VK_TO_NAME[num] || `VK_${num}`;
    }
  }
  if (!vk) return { spec: 'NONE', vk: 0, modMask: 0, label: 'Desactivado' };
  const modPrefix = [];
  if (modMask & 1) modPrefix.push('CTRL');
  if (modMask & 2) modPrefix.push('ALT');
  if (modMask & 4) modPrefix.push('SHIFT');
  const spec = modPrefix.length ? `${modPrefix.join('+')}+${canonicalMain}` : canonicalMain;
  const friendlyMain = FRIENDLY_KEY_LABELS[canonicalMain] || canonicalMain;
  const label = modPrefix.length ? `${modPrefix.join(' + ')} + ${friendlyMain}` : friendlyMain;
  return { spec, vk, modMask, label };
}

function buildHotkeyFromVk(vk, modMask = 0) {
  const num = Number(vk) || 0;
  const mask = Number(modMask) || 0;
  if (num < 4 || num > 254) return parseHotkeySpec('NONE');
  const mainName = VK_TO_NAME[num] || `VK_${num}`;
  const mods = [];
  if (mask & 1) mods.push('CTRL');
  if (mask & 2) mods.push('ALT');
  if (mask & 4) mods.push('SHIFT');
  return parseHotkeySpec(mods.length ? `${mods.join('+')}+${mainName}` : mainName);
}

const PS_WORKER_SCRIPT = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class ScKeyInput {
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT {
        public uint type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion {
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public MOUSEINPUT mi;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT {
        public int dx, dy;
        public uint mouseData, dwFlags, time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    static extern short GetAsyncKeyState(int vKey);

    static readonly object outLock = new object();
    static volatile int watchVk = 0;
    static volatile int watchModMask = 0;
    static volatile bool capturing = false;
    static volatile int captureSeq = 0;
    static Thread watchThread = null;

    public static void WriteLineSafe(string s) {
        lock (outLock) {
            Console.Out.WriteLine(s);
            Console.Out.Flush();
        }
    }

    static bool IsVkDown(int vk) {
        return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    public static void SetWatchSpec(int vk, int modMask) {
        watchVk = vk;
        watchModMask = modMask;
        if (vk > 0 && watchThread == null) {
            watchThread = new Thread(() => {
                bool wasDown = false;
                while (true) {
                    int cur = watchVk;
                    int mods = watchModMask;
                    if (cur <= 0 || capturing) {
                        wasDown = false;
                        Thread.Sleep(cur <= 0 ? 120 : 35);
                        continue;
                    }
                    bool isDown = IsVkDown(cur);
                    if (isDown && mods != 0) {
                        if ((mods & 1) != 0 && !IsVkDown(0x11)) isDown = false;
                        if ((mods & 2) != 0 && !IsVkDown(0x12)) isDown = false;
                        if ((mods & 4) != 0 && !IsVkDown(0x10)) isDown = false;
                    }
                    if (isDown != wasDown) {
                        wasDown = isDown;
                        WriteLineSafe(isDown ? "PTT_DOWN" : "PTT_UP");
                    }
                    Thread.Sleep(20);
                }
            });
            watchThread.IsBackground = true;
            watchThread.Start();
        }
    }

    public static void CancelCapture() {
        captureSeq++;
        capturing = false;
    }

    public static void StartCapture(int timeoutMs) {
        int mySeq = ++captureSeq;
        capturing = true;
        Thread t = new Thread(() => {
            try {
                Thread.Sleep(180);
                bool[] initial = new bool[256];
                for (int vk = 0x04; vk <= 0xFE; vk++) initial[vk] = IsVkDown(vk);

                int pendingModVk = 0;
                long pendingModStart = 0;
                long deadline = Environment.TickCount + Math.Max(1500, Math.Min(20000, timeoutMs));

                while (mySeq == captureSeq && Environment.TickCount < deadline) {
                    for (int vk = 0x04; vk <= 0xFE; vk++) {
                        // Skip generic modifiers, Windows/App keys, and left/right mouse clicks
                        if (vk == 0x10 || vk == 0x11 || vk == 0x12 || vk == 0x5B || vk == 0x5C || vk == 0x5D) continue;
                        bool down = IsVkDown(vk);
                        if (!down) {
                            initial[vk] = false;
                            continue;
                        }
                        if (initial[vk]) continue;

                        if (vk >= 0xA0 && vk <= 0xA5) {
                            if (pendingModVk == 0) {
                                pendingModVk = vk;
                                pendingModStart = Environment.TickCount;
                            }
                            continue;
                        }

                        if (vk == 0x1B) {
                            if (mySeq == captureSeq) {
                                capturing = false;
                                WriteLineSafe("CAPTURED:CANCEL");
                            }
                            return;
                        }

                        int mask = 0;
                        bool raltDown = IsVkDown(0xA5);
                        if ((IsVkDown(0xA2) || IsVkDown(0xA3)) && !(raltDown && !IsVkDown(0xA3))) mask |= 1;
                        if (IsVkDown(0xA4) || raltDown) mask |= 2;
                        if (IsVkDown(0xA0) || IsVkDown(0xA1)) mask |= 4;
                        if (mySeq == captureSeq) {
                            capturing = false;
                            WriteLineSafe("CAPTURED:" + vk + ":" + mask);
                        }
                        return;
                    }

                    // Solo modifier tap (e.g. Right Ctrl, Right Alt, Left Alt, Right Shift)
                    if (pendingModVk != 0) {
                        if (!IsVkDown(pendingModVk) || (Environment.TickCount - pendingModStart) >= 750) {
                            if (mySeq == captureSeq) {
                                capturing = false;
                                WriteLineSafe("CAPTURED:" + pendingModVk + ":0");
                            }
                            return;
                        }
                    }
                    Thread.Sleep(15);
                }

                if (mySeq == captureSeq) {
                    capturing = false;
                    WriteLineSafe("CAPTURED:TIMEOUT");
                }
            } catch {
                if (mySeq == captureSeq) {
                    capturing = false;
                    WriteLineSafe("CAPTURED:TIMEOUT");
                }
            }
        });
        t.IsBackground = true;
        t.Start();
    }

    const uint INPUT_MOUSE = 0;
    const uint INPUT_KEYBOARD = 1;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    const uint MOUSEEVENTF_LEFTUP = 0x0004;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_SCANCODE = 0x0008;

    static void SendMouseLeft(bool up) {
        INPUT[] inp = new INPUT[1];
        inp[0].type = INPUT_MOUSE;
        inp[0].u.mi.dwFlags = up ? MOUSEEVENTF_LEFTUP : MOUSEEVENTF_LEFTDOWN;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SetMouseLeft(bool up) {
        SendMouseLeft(up);
    }

    static void SendScan(ushort scan, bool up) {
        INPUT[] inp = new INPUT[1];
        inp[0].type = INPUT_KEYBOARD;
        inp[0].u.ki.wVk = 0;
        inp[0].u.ki.wScan = scan;
        inp[0].u.ki.dwFlags = KEYEVENTF_SCANCODE | (up ? KEYEVENTF_KEYUP : 0);
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SetKey(ushort scan, bool up) {
        SendScan(scan, up);
    }

    public static void Tap(ushort scan, bool alt, int count, int holdMs) {
        for (int i = 0; i < count; i++) {
            if (alt) { SendScan(0x38, false); Thread.Sleep(35); }
            SendScan(scan, false);
            Thread.Sleep(holdMs);
            SendScan(scan, true);
            if (alt) { Thread.Sleep(35); SendScan(0x38, true); }
            if (i + 1 < count) Thread.Sleep(95);
        }
    }
}
"@
[ScKeyInput]::WriteLineSafe("READY")
while (($line = [Console]::In.ReadLine()) -ne $null) {
    $parts = $line.Trim().Split(' ')
    if ($parts.Length -ge 2 -and $parts[0] -eq 'WATCH') {
        try {
            $vk = [int]$parts[1]
            $mods = if ($parts.Length -ge 3) { [int]$parts[2] } else { 0 }
            [ScKeyInput]::SetWatchSpec($vk, $mods)
            [ScKeyInput]::WriteLineSafe("OK")
        } catch {
            [ScKeyInput]::WriteLineSafe("ERR:" + $_.Exception.Message)
        }
    } elseif ($parts.Length -eq 2 -and $parts[0] -eq 'CAPTURE') {
        try {
            $ms = [int]$parts[1]
            [ScKeyInput]::StartCapture($ms)
            [ScKeyInput]::WriteLineSafe("OK")
        } catch {
            [ScKeyInput]::WriteLineSafe("ERR:" + $_.Exception.Message)
        }
    } elseif ($parts.Length -eq 1 -and $parts[0] -eq 'CANCEL_CAPTURE') {
        try {
            [ScKeyInput]::CancelCapture()
            [ScKeyInput]::WriteLineSafe("OK")
        } catch {
            [ScKeyInput]::WriteLineSafe("ERR:" + $_.Exception.Message)
        }
    } elseif ($parts.Length -eq 2 -and ($parts[0] -eq 'MDOWN' -or $parts[0] -eq 'MUP')) {
        try {
            [ScKeyInput]::SetMouseLeft($parts[0] -eq 'MUP')
            [ScKeyInput]::WriteLineSafe("OK")
        } catch {
            [ScKeyInput]::WriteLineSafe("ERR:" + $_.Exception.Message)
        }
    } elseif ($parts.Length -eq 2 -and ($parts[0] -eq 'DOWN' -or $parts[0] -eq 'UP')) {
        try {
            $scan = [uint16]$parts[1]
            [ScKeyInput]::SetKey($scan, ($parts[0] -eq 'UP'))
            [ScKeyInput]::WriteLineSafe("OK")
        } catch {
            [ScKeyInput]::WriteLineSafe("ERR:" + $_.Exception.Message)
        }
    } elseif ($parts.Length -eq 4) {
        try {
            $scan = [uint16]$parts[0]
            $alt = ($parts[1] -eq '1')
            $cnt = [int]$parts[2]
            $hold = [int]$parts[3]
            [ScKeyInput]::Tap($scan, $alt, $cnt, $hold)
            [ScKeyInput]::WriteLineSafe("OK")
        } catch {
            [ScKeyInput]::WriteLineSafe("ERR:" + $_.Exception.Message)
        }
    }
}
`;

class KeySender {
  constructor(onPttEvent) {
    this.proc = null;
    this.ready = false;
    this.pending = [];
    this.buf = '';
    this.onPttEvent = typeof onPttEvent === 'function' ? onPttEvent : () => {};
    this.watchVk = 0;
    this.watchModMask = 0;
    this.captureResolver = null;
  }

  stop() {
    try { if (this.proc) this.proc.kill(); } catch (_) {}
    this.proc = null;
    this.ready = false;
  }

  start() {
    if (this.proc) return;
    try {
      const encoded = Buffer.from(PS_WORKER_SCRIPT, 'utf16le').toString('base64');
      this.proc = spawn('powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
        '-EncodedCommand', encoded
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });

      this.proc.stdout.on('data', (chunk) => {
        this.buf += chunk.toString('utf8');
        let idx;
        while ((idx = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, idx).trim();
          this.buf = this.buf.slice(idx + 1);
          if (line === 'READY') {
            this.ready = true;
            if (this.watchVk > 0) {
              this.pending.unshift({ cmd: `WATCH ${this.watchVk} ${this.watchModMask}`, sent: false, resolve: () => {} });
            }
            this._flushQueue();
          } else if (line === 'PTT_DOWN' || line === 'PTT_UP') {
            try { this.onPttEvent(line === 'PTT_DOWN'); } catch (_) {}
          } else if (line.startsWith('CAPTURED:')) {
            const cb = this.captureResolver;
            this.captureResolver = null;
            if (cb) {
              const payload = line.slice(9);
              if (payload === 'CANCEL' || payload === 'TIMEOUT') {
                cb({ ok: false, status: payload });
              } else {
                const [vkStr, maskStr] = payload.split(':');
                const parsed = buildHotkeyFromVk(parseInt(vkStr, 10), parseInt(maskStr, 10) || 0);
                cb({ ok: parsed.vk > 0, ...parsed });
              }
            }
          } else if (this.pending.length) {
            const cur = this.pending.shift();
            if (cur) cur.resolve({ ok: line === 'OK', status: line });
            this._flushQueue();
          }
        }
      });

      this.proc.on('exit', () => {
        this.proc = null;
        this.ready = false;
        while (this.pending.length) {
          const cur = this.pending.shift();
          if (cur) cur.resolve({ ok: false, status: 'WORKER_EXITED' });
        }
      });
    } catch (_) {
      this.proc = null;
    }
  }

  _flushQueue() {
    if (!this.ready || !this.proc || !this.pending.length) return;
    const head = this.pending[0];
    if (head && !head.sent) {
      head.sent = true;
      try {
        this.proc.stdin.write(head.cmd + '\n');
      } catch (e) {
        this.pending.shift();
        head.resolve({ ok: false, status: e.message });
      }
    }
  }

  setMouseLeft(down) {
    if (!this.proc) this.start();
    if (!this.proc) return Promise.resolve({ ok: false, status: 'WORKER_UNAVAILABLE' });
    return new Promise((resolve) => {
      const cmd = `${down ? 'MDOWN' : 'MUP'} 0`;
      const entry = { cmd, sent: false, resolve };
      this.pending.push(entry);
      if (this.ready && this.pending.length === 1) this._flushQueue();
      setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) {
          this.pending.splice(i, 1);
          resolve({ ok: false, status: 'TIMEOUT' });
        }
      }, 4000);
    });
  }

  setBrake(down) {
    const scan = ALLOWED_SCANCODES.SPACEBRAKE;
    if (!this.proc) this.start();
    if (!this.proc) return Promise.resolve({ ok: false, status: 'WORKER_UNAVAILABLE' });
    return new Promise((resolve) => {
      const cmd = `${down ? 'DOWN' : 'UP'} ${scan}`;
      const entry = { cmd, sent: false, resolve };
      this.pending.push(entry);
      if (this.ready && this.pending.length === 1) this._flushQueue();
      setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) {
          this.pending.splice(i, 1);
          resolve({ ok: false, status: 'TIMEOUT' });
        }
      }, 4000);
    });
  }

  sendPowerKey({ key, alt = false, count = 1, holdMs = 55 }) {
    const k = String(key || '').toUpperCase();
    const scan = ALLOWED_SCANCODES[k];
    if (!scan) return Promise.resolve({ ok: false, status: 'KEY_NOT_ALLOWED' });
    const safeCount = Math.max(1, Math.min(10, Math.round(Number(count) || 1)));
    const safeHold = Math.max(40, Math.min(900, Math.round(Number(holdMs) || 55)));
    if (!this.proc) this.start();
    if (!this.proc) return Promise.resolve({ ok: false, status: 'WORKER_UNAVAILABLE' });

    return new Promise((resolve) => {
      const cmd = `${scan} ${alt ? '1' : '0'} ${safeCount} ${safeHold}`;
      const entry = { cmd, sent: false, resolve };
      this.pending.push(entry);
      if (this.ready && this.pending.length === 1) this._flushQueue();
      setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) {
          this.pending.splice(i, 1);
          resolve({ ok: false, status: 'TIMEOUT' });
        }
      }, 6000);
    });
  }
  setPttHotkey(keySpec) {
    const parsed = parseHotkeySpec(keySpec);
    this.watchVk = parsed.vk;
    this.watchModMask = parsed.modMask;
    if (!this.proc) {
      if (parsed.vk > 0) this.start();
      return Promise.resolve({ ok: true, key: parsed.spec, vk: parsed.vk, modMask: parsed.modMask, label: parsed.label });
    }
    return new Promise((resolve) => {
      const entry = {
        cmd: `WATCH ${parsed.vk} ${parsed.modMask}`,
        sent: false,
        resolve: (r) => resolve({ ...r, key: parsed.spec, vk: parsed.vk, modMask: parsed.modMask, label: parsed.label })
      };
      this.pending.push(entry);
      if (this.ready && this.pending.length === 1) this._flushQueue();
      setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) {
          this.pending.splice(i, 1);
          resolve({ ok: false, status: 'TIMEOUT', key: parsed.spec, vk: parsed.vk, modMask: parsed.modMask, label: parsed.label });
        }
      }, 4000);
    });
  }

  captureNextHotkey(timeoutMs = 10000) {
    if (!this.proc) this.start();
    if (!this.proc) return Promise.resolve({ ok: false, status: 'WORKER_UNAVAILABLE' });
    if (this.captureResolver) {
      try { this.captureResolver({ ok: false, status: 'REPLACED' }); } catch (_) {}
      this.captureResolver = null;
    }
    const safeMs = Math.max(2000, Math.min(20000, Math.round(Number(timeoutMs) || 10000)));
    return new Promise((resolve) => {
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (this.captureResolver === finish) this.captureResolver = null;
        resolve(res);
      };
      this.captureResolver = finish;
      const timer = setTimeout(() => finish({ ok: false, status: 'TIMEOUT' }), safeMs + 1500);
      const entry = { cmd: `CAPTURE ${safeMs}`, sent: false, resolve: () => {} };
      this.pending.push(entry);
      if (this.ready && this.pending.length === 1) this._flushQueue();
    });
  }

  cancelCapture() {
    if (this.captureResolver) {
      try { this.captureResolver({ ok: false, status: 'CANCEL' }); } catch (_) {}
      this.captureResolver = null;
    }
    if (!this.proc || !this.ready) return Promise.resolve({ ok: true });
    return new Promise((resolve) => {
      const entry = { cmd: 'CANCEL_CAPTURE', sent: false, resolve };
      this.pending.push(entry);
      if (this.pending.length === 1) this._flushQueue();
      setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) {
          this.pending.splice(i, 1);
          resolve({ ok: false, status: 'TIMEOUT' });
        }
      }, 2000);
    });
  }
}

module.exports = { KeySender, PTT_VK_CODES, parseHotkeySpec, buildHotkeyFromVk };
