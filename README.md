# Monkeys Voice + Star Citizen Telemetry HUD (ES / EN)

Asistente de voz táctico gratuito y monitor de telemetría para **Star Citizen**, con cambio rápido entre Español e Inglés, auto-sync de parches y módulo opcional de música en Discord.

Free tactical voice assistant and telemetry HUD for **Star Citizen**, with instant Spanish / English switching, patch auto-sync, and optional Discord music module.

---

## Descarga rápida (Windows Portable)

Descarga el paquete listo para usar desde la sección de Releases:

👉 **[Descargar Monkeys-Voice-v2.0.0-Portable.zip](https://github.com/geroo1991/monkeys-voice/releases/latest)**

No incluye credenciales personales ni perfiles de navegador/voz.

---

## Instalación en 5 pasos (Español)

1. Descarga `Monkeys-Voice-v2.0.0-Portable.zip` desde [Releases](https://github.com/geroo1991/monkeys-voice/releases/latest) y descomprímelo en una carpeta fija (por ejemplo, `Documentos\Monkeys-Voice`).
2. Haz doble clic en **`Instalar-Monkeys-Voice.bat`**.
   - Crea los accesos directos **Monkeys Voice** y **SC Telemetry HUD** en el Escritorio.
   - Configura el inicio automático al abrir Star Citizen.
   - Requiere Chrome o Edge y **Node.js LTS** (si tienes Elgato Stream Deck ya lo incluye; si no, el instalador te abre [nodejs.org](https://nodejs.org/)).
3. En Star Citizen ve a **Opciones → Comms, FOIP y Telemetría** y activa **Game Telemetry** y **Game Telemetry Actions**.
4. Copia tu **Passphrase** de Star Citizen y pégala una sola vez en el botón **Telemetría** dentro de Monkeys Voice.
5. Permite el acceso al micrófono cuando se abra la ventana. *(Opcional: si quieres música en Discord, pega tu propio Bot Token en el panel de Música dentro de la app.)*

---

## Quick Start (English)

1. Download `Monkeys-Voice-v2.0.0-Portable.zip` from [Releases](https://github.com/geroo1991/monkeys-voice/releases/latest) and extract it to a permanent folder (e.g., `Documents\Monkeys-Voice`).
2. Double-click **`Instalar-Monkeys-Voice.bat`**.
   - Creates **Monkeys Voice** and **SC Telemetry HUD** Desktop shortcuts and auto-start when launching Star Citizen.
   - Requires Chrome or Edge and **Node.js LTS** (auto-detected if Elgato Stream Deck is installed).
3. In Star Citizen: **Options → Comms, FOIP & Telemetry** → enable **Game Telemetry** and **Game Telemetry Actions**.
4. Copy your Star Citizen **Passphrase** and paste it once into the **Telemetry** button inside Monkeys Voice.
5. Allow microphone access when prompted. *(Optional: paste your own Discord Bot Token in the Music panel inside the app.)*

---

## Desarrollo / Desde el código fuente

Si clonas este repositorio en lugar de usar el ZIP portable:

```powershell
npm install
Copy-Item config.example.json config.json
```

Si vas a usar el módulo de música en Discord, coloca `yt-dlp.exe` en la carpeta del proyecto (o ten `yt-dlp` en el `PATH`) y configura tu propio `discordToken` desde la app o en `config.json`.