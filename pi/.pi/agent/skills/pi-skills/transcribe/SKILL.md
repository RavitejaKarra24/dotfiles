---
name: transcribe
description: Local speech-to-text transcription on Apple Silicon macOS. Supports wav directly and other audio formats via ffmpeg.
disable-model-invocation: true
---

# Transcribe

Local speech-to-text using `parakeet-cpp-transcribe` on Apple Silicon macOS.

## Usage

```bash
{baseDir}/transcribe.sh <audio-file>
```

Resolve `{baseDir}` to the loaded SKILL.md directory. The helper resolves its physical directory (`pwd -P`) and uses **its parent's `bin/`**: `../bin/parakeet-cpp-transcribe`. In this standalone installation that is the physical `pi-skills/bin/`, not an assumed extension directory.

The helper pins binary release `parakeet-cpp-transcribe-v0.1.2` from `badlogic/pibot` (not latest). It downloads/extracts the binary if absent or if its `--help` lacks `--text`; the binary may download its model when missing. Do not run the helper as a preflight or silently trigger downloads. First check platform (`uname -s`, `uname -m`), `command -v curl`, `command -v tar`, `command -v ffmpeg` for non-WAV input, and file/executable existence for the resolved binary. Ask for approval for any required binary/model download; disclose when offline transcription cannot run. Model cache details are not established by this shell helper, so do not invent a location.

## Output

Plain text timestamped in 15 second chunks is written to stdout:

```text
[00:00-00:15] transcript text
[00:15-00:30] more transcript text
```

Model/GGML diagnostic logs are written to stderr. Redirect stderr to hide them:

```bash
{baseDir}/transcribe.sh <audio-file> 2>/dev/null
```

## Requirements

- Apple Silicon macOS only
- `curl` and `tar`
- `ffmpeg` for non-WAV input; if absent, explain the blocker and ask before installing it
