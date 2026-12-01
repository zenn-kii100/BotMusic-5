# Five Jockie-style Discord Music Bots (JavaScript)

A configurable multi-account Discord music-bot starter project with shared prefix handling, automatic bot selection, manual bot targeting, and isolated player queues.

## Features
- Shared prefix command routing (`s!` by default)
- Auto-selection for `play`/`search`/`join` commands
- Manual bot targeting via mention syntax like `@Bot 2 play song`
- One independent player and queue per bot/server
- Shows the current song as the voice channel status while playing
- Shows the latest song as a Listening activity on each bot
- Slash commands for each bot
- Lavalink + Kazagumo integration
- Queue controls, loop/shuffle, and volume commands
- Optional artist-based autoplay when a queue runs out

## Requirements
- Windows 10/11 or Linux/macOS
- Node.js 20.18+
- Java runtime for Lavalink
- Discord bot applications (five by default)
- One or more Lavalink v4 instances
- Grant the bots the **Set Voice Channel Status** permission in the voice channels where they play

## Setup
1. Copy `.env.example` to `.env` and replace every placeholder with your own credentials and settings. Never commit or share `.env`.
2. Install dependencies:
   npm install
3. Start Lavalink with the config in `lavalink/application.yml`.
4. Deploy slash commands:
   npm run deploy
5. Start the bots:
   npm start

## Environment variables
See `.env.example` for the complete list, including settings for two Lavalink nodes. `BOT_COUNT` controls how many bot accounts are started and receives slash commands; it defaults to 5 and supports values from 1 to 24. Provide `BOT1_TOKEN`/`BOT1_CLIENT_ID` through `BOT{BOT_COUNT}_TOKEN`/`BOT{BOT_COUNT}_CLIENT_ID`. The 24-bot maximum leaves room for the “Auto select” entry within Discord's 25-choice limit. `GUILD_ID` is optional; when set, slash commands are registered only in that server.

## Commands
- `s!play <song or URL>`
- `s!search <song>`
- `s!join`
- `s!leave`
- `s!pause`
- `s!resume`
- `s!skip`
- `s!stop`
- `s!queue`
- `s!nowplaying`
- `s!volume <1-100>`
- `s!shuffle`
- `s!loop <none|track|queue>`
- `s!autoplay <on|off>`
- `s!help`

Autoplay searches for another track by the previous track's artist when the queue empties. Enable it with `s!autoplay on` or `/autoplay mode:on`; stop/leave turns it off.

Manual command examples:
- `@Bot 2 play song`
- `@Bot 3 queue`
- `@Bot 4 queue`
- `@Bot 5 queue`

## Notes
This project is intended as a starter template for experimenting with multi-bot Discord music features. Adjust the prefix, Lavalink settings, and queue limits to fit your server setup.
