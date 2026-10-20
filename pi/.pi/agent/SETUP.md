# Setup

Clone or copy this repository to `~/.pi/agent`, then install its dependencies:

```sh
cd ~/.pi/agent
npm install
```

## Exa

The `exa-search` extension provides `search`, `scrape` (one page), and `get_contents` (a batch of known URLs) using [Exa](https://exa.ai/docs).

Export `EXA_API_KEY` in the shell before launching Pi. The extension also supports `EXA_API_KEY` in the machine-local `~/.pi/agent/.env` file, with the process environment taking precedence. Never commit the key. If the key was exported after Pi started, restart Pi from that shell; otherwise `/reload` is sufficient.

Search supports domain/date filters, news and other categories, and optional page text. For multiple pages on one website, use `search` with `includeDomains`, then `get_contents`. This is not exhaustive full-site crawling; there is no `crawl` tool or image search. Use browser automation when pages require interaction or JavaScript rendering.

To disable this integration, exclude `extensions/exa-search/index.ts` in Pi's extension settings.

## fd and rg tools

The `file-search` extension registers `fd` and `rg` as model tools. No setup is normally needed: at startup it silently uses a system-installed `fd` (or `fdfind` on Debian/Ubuntu) and `rg` when available, or an existing fallback binary in `~/.pi/agent/bin/`. Only when neither exists does it download an official release binary (macOS/Linux, arm64/x64, over HTTPS) into `~/.pi/agent/bin/` and show a one-time notification. If your platform is unsupported, install `fd` and `rg` with your package manager and restart pi.

## Theme

Add the included theme to `~/.pi/agent/settings.json` while keeping your existing settings:

```json
{
  "theme": "github-dark-default"
}
```

Pi will load the extensions, skills, and theme from their directories the next time it starts.
