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
  SHIP_REPAIR: 0x58     // Engineering MFD Repair All (bind Left Alt + F12 in Star Citizen Engineering Keybinds)
};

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
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
while (($line = [Console]::In.ReadLine()) -ne $null) {
    $parts = $line.Trim().Split(' ')
    if ($parts.Length -eq 2 -and ($parts[0] -eq 'MDOWN' -or $parts[0] -eq 'MUP')) {
        try {
            [ScKeyInput]::SetMouseLeft($parts[0] -eq 'MUP')
            [Console]::Out.WriteLine("OK")
        } catch {
            [Console]::Out.WriteLine("ERR:" + $_.Exception.Message)
        }
        [Console]::Out.Flush()
    } elseif ($parts.Length -eq 2 -and ($parts[0] -eq 'DOWN' -or $parts[0] -eq 'UP')) {
        try {
            $scan = [uint16]$parts[1]
            [ScKeyInput]::SetKey($scan, ($parts[0] -eq 'UP'))
            [Console]::Out.WriteLine("OK")
        } catch {
            [Console]::Out.WriteLine("ERR:" + $_.Exception.Message)
        }
        [Console]::Out.Flush()
    } elseif ($parts.Length -eq 4) {
        try {
            $scan = [uint16]$parts[0]
            $alt = ($parts[1] -eq '1')
            $cnt = [int]$parts[2]
            $hold = [int]$parts[3]
            [ScKeyInput]::Tap($scan, $alt, $cnt, $hold)
            [Console]::Out.WriteLine("OK")
        } catch {
            [Console]::Out.WriteLine("ERR:" + $_.Exception.Message)
        }
        [Console]::Out.Flush()
    }
}
`;

class KeySender {
  constructor() {
    this.proc = null;
    this.ready = false;
    this.pending = [];
    this.buf = '';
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
            this._flushQueue();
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
}

module.exports = { KeySender };
