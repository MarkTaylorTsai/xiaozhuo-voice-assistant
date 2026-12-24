# XiaoZhuo (小桌)

A voice assistant for the Windows desktop. Press a hotkey, talk (Traditional Chinese first), and it answers, looks things up, handles files and operates the PC. It uses your own AI provider API key. The interface is in Traditional Chinese only.

[繁體中文（完整說明）](README.md)

> **Personal, unofficial project.** Not affiliated with or endorsed by Anthropic, Marvel, Disney, Microsoft, LINE or Apple. Provided as is, without warranty.

## Install

Needs Windows 10/11 x64, 8 GB RAM, about 2 GB of disk, a microphone and an API key.

1. Download `XiaoZhuo-Assistant-Setup-1.0.0.exe` from [Releases](https://github.com/MarkTaylorTsai/xiaozhuo-voice-assistant/releases/latest) and run it.
2. Choose a provider and paste your API key when asked.
3. Press `Ctrl+Alt+J` and talk.

The first run downloads a speech recognition model of about 250 MB. **The installers are not code-signed**, so SmartScreen will warn you: compare the file's SHA-256 with `SHA256SUMS.txt` on the release page first (`Get-FileHash <file>`).

From source (Node.js 22+ and Git):

```powershell
git clone https://github.com/MarkTaylorTsai/xiaozhuo-voice-assistant.git
cd xiaozhuo-voice-assistant
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

## API key only

Claude subscription login (Pro/Max) is not supported. Anthropic does not permit third-party products to offer Claude.ai login or to route requests through subscription credentials ([source](https://code.claude.com/docs/en/legal-and-compliance), [source](https://code.claude.com/docs/en/agent-sdk/overview), checked 2026-12-24). Your provider bills you directly, so set a spending limit there. OpenAI, Gemini, OpenRouter, Ollama and others also work.

## Safety

- It asks before common commands that delete, send things out, change system settings, install software or overwrite files, before reading key files, and before using the mouse and keyboard.
- Confirmation-free mode, periodic screen observation, the wake word, autostart, LINE, phone access and online voices are all off by default.
- The confirmation is pattern matching on commands. **It is not a sandbox**, and unusual commands can slip through. Keep backups and do not use it on a machine with sensitive data.
- Speech is recognised locally. Transcripts, screenshots and file contents it reads go to the AI provider you chose. There is no telemetry. See [SECURITY.md](SECURITY.md).

## Optional parts

- **Wake word** "Hey Jarvis": a ready-made openWakeWord model under CC BY-NC-SA 4.0 (non-commercial only). It is not included; it is downloaded from the original project only after you agree. The phrase comes from that model.
- **Desktop app**: a chat client that connects to a running assistant.
- **iPhone app**: source only, build it yourself with Xcode ([ios/README.md](ios/README.md)). There is no Android version.

## Uninstall

Remove 小桌助理 and 小桌桌面版 in Windows Settings → Apps. Your data stays in `%USERPROFILE%\.xiaozhuo` and `%APPDATA%\XiaoZhuo Desktop`; delete those folders yourself.

## Licence

Code: [MIT](LICENSE). Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
