require("dotenv").config();

const {
  Client, GatewayIntentBits, Partials, EmbedBuilder, ActivityType,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags
} = require("discord.js");
const { Kazagumo } = require("kazagumo");
const { Connectors } = require("shoukaku");
const { getBotCount } = require("./bot-config");

const PREFIX = process.env.PREFIX || "s!";
const DEFAULT_VOLUME = Number(process.env.DEFAULT_VOLUME || 80);
const MAX_QUEUE = Number(process.env.MAX_QUEUE || 200);
const MUSIC_ACTIVITY_EMOJI = "<a:rex_love:1565676984879677561>";

const botCount = getBotCount();
const botSpecs = Array.from({ length: botCount }, (_, index) => index + 1).map(number => ({
  number,
  token: process.env[`BOT${number}_TOKEN`],
  clientId: process.env[`BOT${number}_CLIENT_ID`]
}));

if (botSpecs.some(b => !b.token || !b.clientId)) {
  console.error(`Please fill BOT1..BOT${botCount}_TOKEN and BOT1..BOT${botCount}_CLIENT_ID in .env`);
  process.exit(1);
}

const runtimes = new Map();
const claimedMessages = new Set();
const autoplayGuilds = new Set();
const autoplayPending = new Set();
const lastTracks = new Map();
const nowPlayingMessages = new Map();

function runtimeGuildKey(runtime, guildId) {
  return `${runtime.number}:${guildId}`;
}

const nodes = [{
  name: process.env.LAVALINK_NAME || "Main",
  url: `${process.env.LAVALINK_HOST || "127.0.0.1"}:${process.env.LAVALINK_PORT || "2333"}`,
  auth: process.env.LAVALINK_PASSWORD || "youshallnotpass",
  secure: String(process.env.LAVALINK_SECURE).toLowerCase() === "true"
}];

if (process.env.LAVALINK_2_HOST && process.env.LAVALINK_2_PORT && process.env.LAVALINK_2_PASSWORD) {
  nodes.push({
    name: process.env.LAVALINK_2_NAME || "Secondary",
    url: `${process.env.LAVALINK_2_HOST}:${process.env.LAVALINK_2_PORT}`,
    auth: process.env.LAVALINK_2_PASSWORD,
    secure: String(process.env.LAVALINK_2_SECURE).toLowerCase() === "true"
  });
}

function voiceChannelOf(member) {
  return member?.voice?.channel ?? null;
}

function playerFor(runtime, guildId) {
  return runtime.manager.players.get(guildId) || null;
}

async function setVoiceChannelStatus(runtime, player, status) {
  await runtime.client.rest.put(`/channels/${player.voiceId}/voice-status`, {
    body: { status }
  });
}

function logVoiceStatusError(runtime, player, error) {
  if (error?.code === 10003 || error?.rawError?.code === 10003) {
    console.warn(`Voice channel ${player.voiceId} no longer exists for Music Bot ${runtime.number}.`);
    return;
  }
  console.error(`Unable to update voice channel status for Music Bot ${runtime.number}:`, error);
}

function attachMusicActivity(client, manager) {
  const activePlayers = new Map();
  let lastActivity = "";

  function updateActivity() {
    if (!client.user) return;

    const current = [...activePlayers.values()]
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    const activityName = current
      ? [...`🎵 Playing: ${current.name}`].slice(0, 128).join("")
      : `${PREFIX}help`;
    if (lastActivity === activityName) return;

    client.user.setPresence({
      activities: [{ name: activityName, type: ActivityType.Listening }]
    });
    lastActivity = activityName;
    console.log(`[MUSIC ACTIVITY] Set listening activity to: ${activityName}`);
  }

  manager.on("playerStart", (player, track) => {
    const fullName = track.author ? `${track.title} - ${track.author}` : track.title;
    const name = [...(fullName || "Unknown Song")].slice(0, 128).join("");
    activePlayers.set(player.guildId, { name, startedAt: Date.now() });
    updateActivity();
  });

  const clearPlayer = player => {
    activePlayers.delete(player.guildId);
    updateActivity();
  };
  manager.on("playerEmpty", clearPlayer);
  manager.on("playerDestroy", clearPlayer);

  if (client.isReady()) updateActivity();
  else client.once(Events.ClientReady, updateActivity);
}

function findActiveRuntime(guildId, voiceId = null) {
  // If a player is already active in the user's voice channel, keep using it.
  for (const runtime of runtimes.values()) {
    const p = playerFor(runtime, guildId);
    if (p && (!voiceId || p.voiceId === voiceId)) return runtime;
  }
  return null;
}

function chooseRuntime(guildId, voiceId, requested = "auto") {
  if (requested !== "auto") {
    const selected = runtimes.get(Number(requested));
    if (!selected) throw new Error(`Bot ${requested} is not ready.`);
    const existing = playerFor(selected, guildId);
    if (existing && existing.voiceId !== voiceId) {
      throw new Error(`Bot ${requested} is already playing in another voice channel in this server.`);
    }
    // Do not allow two bots from this project to occupy the same voice channel.
    for (const other of runtimes.values()) {
      if (other.number !== selected.number) {
        const p = playerFor(other, guildId);
        if (p && p.voiceId === voiceId) {
          throw new Error(`That voice channel is already being served by Bot ${other.number}.`);
        }
      }
    }
    return selected;
  }

  const active = findActiveRuntime(guildId, voiceId);
  if (active) return active;

  for (const runtime of runtimes.values()) {
    const p = playerFor(runtime, guildId);
    if (!p) return runtime;
  }
  throw new Error(`All ${botSpecs.length} bots are busy in this server. Try again after one leaves.`);
}

async function getOrCreatePlayer(runtime, messageOrInteraction, voiceChannel) {
  const guild = messageOrInteraction.guild;
  const textChannel = messageOrInteraction.channel;
  let player = playerFor(runtime, guild.id);

  if (player) {
    if (player.voiceId !== voiceChannel.id) {
      throw new Error(`Bot ${runtime.number} is already in another voice channel in this server.`);
    }
    return player;
  }

  player = await runtime.manager.createPlayer({
    guildId: guild.id,
    textId: textChannel.id,
    voiceId: voiceChannel.id,
    volume: DEFAULT_VOLUME,
    deaf: true
  });
  return player;
}

async function addSearch(runtime, messageOrInteraction, query, voiceChannel) {
  const player = await getOrCreatePlayer(runtime, messageOrInteraction, voiceChannel);
  const result = await runtime.manager.search(query, {
    requester: messageOrInteraction.user || messageOrInteraction.author
  });

  if (!result.tracks?.length) {
    throw new Error("No results found. Check the URL or try another search phrase.");
  }

  const currentLength = player.queue.length || 0;
  if (currentLength + result.tracks.length > MAX_QUEUE) {
    throw new Error(`Queue limit is ${MAX_QUEUE} tracks.`);
  }

  if (result.type === "PLAYLIST") player.queue.add(result.tracks);
  else player.queue.add(result.tracks[0]);

  if (!player.playing && !player.paused) await player.play();

  const first = result.tracks[0];
  return {
    player,
    count: result.tracks.length,
    title: first.title,
    author: first.author,
    playlist: result.type === "PLAYLIST"
  };
}

function musicEmbed(title, description, runtime) {
  return new EmbedBuilder()
    .setColor(0xE84A7F)
    .setTitle(title)
    .setDescription(description);
}

function playbackControls(runtime, guildId, autoplayEnabled) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`music:${runtime.number}:${guildId}:pause`).setLabel("Pause").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`music:${runtime.number}:${guildId}:skip`).setLabel("Skip").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`music:${runtime.number}:${guildId}:leave`).setLabel("Leave").setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`music:${runtime.number}:${guildId}:autoplay`)
      .setLabel(`Autoplay: ${autoplayEnabled ? "On" : "Off"}`)
      .setStyle(autoplayEnabled ? ButtonStyle.Success : ButtonStyle.Secondary)
  );
}

async function setAutoplayEnabled(runtime, guildId, enabled) {
  const key = runtimeGuildKey(runtime, guildId);
  if (enabled) autoplayGuilds.add(key);
  else autoplayGuilds.delete(key);

  const message = nowPlayingMessages.get(key);
  if (!message) return;
  try {
    await message.edit({ components: [playbackControls(runtime, guildId, enabled)] });
  } catch (error) {
    console.error(`Unable to update autoplay button for Music Bot ${runtime.number} in guild ${guildId}:`, error);
  }
}

async function removeNowPlayingMessage(runtime, guildId) {
  const key = runtimeGuildKey(runtime, guildId);
  const message = nowPlayingMessages.get(key);
  if (!message) return;
  nowPlayingMessages.delete(key);
  try {
    await message.delete();
  } catch (error) {
    console.error(`Unable to delete now-playing message for Music Bot ${runtime.number} in guild ${guildId}:`, error);
  }
}

async function replyMessage(message, content) {
  return message.reply({ content, allowedMentions: { repliedUser: false } });
}

async function sendNowPlaying(channel, runtime, player) {
  const track = player.queue.current;
  if (!track) return channel.send("Nothing is playing right now.");
  const embed = musicEmbed("🎶 Now Playing", `**${MUSIC_ACTIVITY_EMOJI} [${track.title}](${track.uri || ""})**\nby ${track.author || "Unknown"}`, runtime);
  await channel.send({ embeds: [embed] });
}

function queueDescription(player) {
  const current = player.queue.current;
  const upcoming = [...player.queue].slice(0, 10);
  let out = current ? `**Now:** ${current.title}\n\n` : "";
  if (!upcoming.length) out += "No upcoming tracks.";
  else out += upcoming.map((t, i) => `**${i + 1}.** ${t.title} — ${t.author || "Unknown"}`).join("\n");
  if (player.queue.length > 10) out += `\n…and ${player.queue.length - 10} more.`;
  return out;
}

async function runCommand(runtime, messageOrInteraction, command, args, options = {}) {
  const guild = messageOrInteraction.guild;
  const channel = messageOrInteraction.channel;
  const member = messageOrInteraction.member;
  const voice = voiceChannelOf(member);
  const isInteraction = Boolean(messageOrInteraction.isChatInputCommand?.());

  const send = async (payload) => {
    if (isInteraction) {
      if (messageOrInteraction.deferred || messageOrInteraction.replied) return messageOrInteraction.followUp(payload);
      return messageOrInteraction.reply(payload);
    }
    if (typeof payload === "string") return replyMessage(messageOrInteraction, payload);
    return messageOrInteraction.reply(payload);
  };

  if (!guild) return send("This command can only be used inside a server.");

  const aliases = {
    p: "play", search: "play", np: "nowplaying", playing: "nowplaying",
    q: "queue", s: "skip", dc: "leave", disconnect: "leave",
    vol: "volume", loopqueue: "loop"
  };
  command = aliases[command] || command;

  if (command === "help") {
    return send({ embeds: [musicEmbed("🎵 Music Commands", [
      `**${PREFIX}play / p <song or URL>** — play or queue`,
      `**${PREFIX}search <song>** — search and queue first result`,
      `**${PREFIX}join** / **${PREFIX}leave** — join or leave voice`,
      `**${PREFIX}pause** / **${PREFIX}resume** / **${PREFIX}skip / s**`,
      `**${PREFIX}stop** — stop and clear queue`,
      `**${PREFIX}queue / q** / **${PREFIX}nowplaying / np**`,
      `**${PREFIX}volume / vol <1-100>**`,
      `**${PREFIX}shuffle** / **${PREFIX}loop <none|track|queue>**`,
      `**${PREFIX}autoplay <on|off>** — find artist-based tracks when the queue ends`,
      "",
      `Auto: \`${PREFIX}play song\``,
      "Manual: mention a bot, then command: `@Bot 2 play song`"
    ].join("\n"), runtime)] });
  }

  if (!voice && ["play", "join", "search"].includes(command)) {
    return send("Join a voice channel first.");
  }

  if (command === "play" || command === "search") {
    const query = options.query || args.join(" ").trim();
    if (!query) return send(`Usage: ${PREFIX}play <song name or URL>`);
    const target = options.bot || "auto";
    let selected;
    try {
      selected = chooseRuntime(guild.id, voice.id, target);
      const result = await addSearch(selected, messageOrInteraction, query, voice);
      if (command === "play") {
        const queueStatus = result.playlist
          ? `<a:info:1557339053047812146> : **${result.title}** (${result.count} tracks)`
          : `<a:icon_tick:1557337228253077574> : **${result.title}**`;
        return send(queueStatus);
      }
      return isInteraction && messageOrInteraction.deferred
        ? messageOrInteraction.deleteReply()
        : undefined;
    } catch (error) {
      return send(`<a:icon_cross:1557336400108593213> ${error.message}`);
    }
  }

  if (command === "join") {
    try {
      const selected = chooseRuntime(guild.id, voice.id, options.bot || "auto");
      await getOrCreatePlayer(selected, messageOrInteraction, voice);
      return send(`Joined **${voice.name}** using Music Bot ${selected.number}.`);
    } catch (error) { return send(`<a:icon_cross:1557336400108593213> ${error.message}`); }
  }

  const player = playerFor(runtime, guild.id);
  if (command === "leave" || command === "stop") {
    if (!player) return send("This bot has no active player in this server.");
    await setAutoplayEnabled(runtime, guild.id, false);
    if (command === "stop") {
      player.queue.clear();
      await setVoiceChannelStatus(runtime, player, "").catch(error => logVoiceStatusError(runtime, player, error));
      player.skip();
      return send(`⏹️ Stopped and cleared Music Bot ${runtime.number}'s queue.`);
    }
    await setVoiceChannelStatus(runtime, player, "").catch(error => logVoiceStatusError(runtime, player, error));
    runtime.manager.destroyPlayer(guild.id);
    return send(`👋 Music Bot ${runtime.number} left the voice channel.`);
  }

  if (!player) return send(`Music Bot ${runtime.number} has no active player here. Use \`${PREFIX}play\` first.`);

  switch (command) {
    case "autoplay": {
      const mode = String(options.mode || args[0] || "").toLowerCase();
      if (!["on", "off"].includes(mode)) return send(`Usage: ${PREFIX}autoplay <on|off>`);
      await setAutoplayEnabled(runtime, guild.id, mode === "on");
      return send(mode === "on" ? "🔀 Autoplay enabled." : "⏹️ Autoplay disabled.");
    }
    case "pause":
      if (player.paused) return send("Already paused.");
      player.pause(true);
      return send(`⏸️ Paused by Music Bot ${runtime.number}.`);
    case "resume":
      if (!player.paused) return send("Playback is not paused.");
      player.pause(false);
      return send(`▶️ Resumed by Music Bot ${runtime.number}.`);
    case "skip":
      if (!player.queue.current) return send("Nothing is playing.");
      player.skip();
      return send(`⏭️ Skipped by Music Bot ${runtime.number}.`);
    case "queue":
      return send({ embeds: [musicEmbed("📜 Queue", queueDescription(player), runtime)] });
    case "nowplaying":
      return send({ embeds: [musicEmbed("🎶 Now Playing",
        player.queue.current ? `**${MUSIC_ACTIVITY_EMOJI} ${player.queue.current.title}** — ${player.queue.current.author || "Unknown"}` : "Nothing is playing.", runtime)] });
    case "volume": {
      const amount = Number(options.amount ?? args[0]);
      if (!Number.isInteger(amount) || amount < 1 || amount > 100) return send(`Usage: ${PREFIX}volume <1-100>`);
      await player.setVolume(amount);
      return send(`🔊 Volume set to **${amount}%**.`);
    }
    case "shuffle":
      if (player.queue.length < 2) return send("Need at least two queued tracks to shuffle.");
      player.queue.shuffle();
      return send("🔀 Queue shuffled.");
    case "loop": {
      const mode = options.mode || args[0];
      if (!["none", "track", "queue"].includes(mode)) return send(`Usage: ${PREFIX}loop <none|track|queue>`);
      player.setLoop(mode);
      return send(`🔁 Loop mode: **${mode}**.`);
    }
    default:
      return send(`Unknown command. Use \`${PREFIX}help\`.`);
  }
}

function parsePrefixMessage(message, runtime) {
  if (!message.guild || message.author.bot) return null;
  const content = message.content.trim();

  // Mention syntax: @Bot play song. Only the mentioned bot handles it.
  const mentionMatch = content.match(/^<@!?(\d+)>\s+([a-zA-Z]+)(?:\s+([\s\S]*))?$/);
  if (mentionMatch) {
    if (mentionMatch[1] !== runtime.client.user.id) return null;
    return { command: mentionMatch[2].toLowerCase(), args: (mentionMatch[3] || "").trim().split(/\s+/).filter(Boolean), manual: true };
  }

  // Shared prefix: one listener claims the message, then chooses a free bot.
  if (!content.toLowerCase().startsWith(PREFIX.toLowerCase())) return null;
  const body = content.slice(PREFIX.length).trim();
  if (!body) return null;
  const [command, ...args] = body.split(/\s+/);
  return { command: command.toLowerCase(), args, manual: false };
}

function createRuntime(spec) {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent
    ],
    partials: [Partials.Channel]
  });

  const manager = new Kazagumo({
    defaultSearchEngine: "youtube",
    send: (guildId, payload) => {
      const guild = client.guilds.cache.get(guildId);
      if (guild) guild.shard.send(payload);
    }
  }, new Connectors.DiscordJS(client), nodes, { resume: true, resumeTimeout: 60, resumeByLibrary: true });

  manager.shoukaku.on("ready", name => {
    console.log(`Lavalink node ${name} ready for Music Bot ${spec.number}.`);
  });
  manager.shoukaku.on("error", (name, error) => {
    console.error(`Lavalink node ${name} error for Music Bot ${spec.number}:`, error);
  });
  manager.shoukaku.on("close", (name, code, reason) => {
    console.warn(`Lavalink node ${name} closed for Music Bot ${spec.number} (code ${code}): ${reason || "No reason provided"}`);
  });

  const runtime = { ...spec, client, manager };
  runtimes.set(spec.number, runtime);
  attachMusicActivity(client, manager);

  manager.on("playerStart", async (player, track) => {
    const key = runtimeGuildKey(runtime, player.guildId);
    lastTracks.set(key, track);
    const voiceStatus = [...`${MUSIC_ACTIVITY_EMOJI} Playing: ${track.title}`].slice(0, 500).join("");
    await setVoiceChannelStatus(runtime, player, voiceStatus)
      .catch(error => logVoiceStatusError(runtime, player, error));
    const textChannel = client.channels.cache.get(player.textId);
    if (textChannel?.isTextBased()) {
      const embed = musicEmbed("<a:music:1557339943120928789> Now Playing", `**${MUSIC_ACTIVITY_EMOJI} ${track.title}**\nby ${track.author || "Unknown"}`, runtime);
      await removeNowPlayingMessage(runtime, player.guildId);
      try {
        const message = await textChannel.send({
          embeds: [embed],
          components: [playbackControls(runtime, player.guildId, autoplayGuilds.has(key))]
        });
        nowPlayingMessages.set(key, message);
      } catch (error) {
        console.error(`Unable to send now-playing message for Music Bot ${runtime.number} in guild ${player.guildId}:`, error);
      }
    }
  });

  manager.on("playerEnd", async player => {
    await removeNowPlayingMessage(runtime, player.guildId);
  });

  manager.on("playerEmpty", async player => {
    await setVoiceChannelStatus(runtime, player, "<a:info:1557339053047812146> Waiting for listeners")
      .catch(error => logVoiceStatusError(runtime, player, error));
    const key = runtimeGuildKey(runtime, player.guildId);
    if (autoplayGuilds.has(key)) {
      if (autoplayPending.has(key)) return;
      autoplayPending.add(key);
      try {
        const previous = lastTracks.get(key);
        if (!previous) throw new Error("No previous track is available for autoplay.");

        const query = previous.author || previous.title;
        const result = await manager.search(query, { requester: client.user });
        const candidates = (result?.tracks || []).filter(track =>
          !(previous.uri && track.uri === previous.uri) &&
          !(previous.identifier && track.identifier === previous.identifier) &&
          !(track.title === previous.title && track.author === previous.author)
        );
        if (!candidates.length) throw new Error(`No new tracks found for "${query}".`);

        if (!autoplayGuilds.has(key) || player.queue.length > 0) return;
        player.queue.add(candidates[Math.floor(Math.random() * candidates.length)]);
        if (!player.playing && !player.paused) await player.play();
        return;
      } catch (error) {
        console.error(`Autoplay failed for Music Bot ${spec.number} in guild ${player.guildId}:`, error);
        const textChannel = client.channels.cache.get(player.textId);
        if (textChannel?.isTextBased()) {
          await textChannel.send("Autoplay couldn't find another track. Add a song or try again later.").catch(() => {});
        }
      } finally {
        autoplayPending.delete(key);
      }
    }
    if (!autoplayGuilds.has(key)) {
      const textChannel = client.channels.cache.get(player.textId);
      if (textChannel?.isTextBased()) textChannel.send("Queue finished.").catch(() => {});
    }
  });

  manager.on("playerDestroy", player => {
    const key = runtimeGuildKey(runtime, player.guildId);
    autoplayGuilds.delete(key);
    autoplayPending.delete(key);
    lastTracks.delete(key);
    void removeNowPlayingMessage(runtime, player.guildId);
  });

  client.on(Events.ChannelDelete, channel => {
    const player = channel.guild && playerFor(runtime, channel.guild.id);
    if (player?.voiceId === channel.id) {
      runtime.manager.destroyPlayer(player.guildId);
    }
  });

  client.once(Events.ClientReady, readyClient => {
    console.log(`✅ Music Bot ${spec.number} ready: ${readyClient.user.tag}`);
  });

  client.on(Events.MessageCreate, async message => {
    const parsed = parsePrefixMessage(message, runtime);
    if (!parsed) return;

    if (!parsed.manual) {
      if (claimedMessages.has(message.id)) return;
      claimedMessages.add(message.id);
      setTimeout(() => claimedMessages.delete(message.id), 30_000);
      // Every connected client can claim the shared-prefix command; this listener
      // routes it to the first free bot from the shared runtime registry.
      try {
        const voice = voiceChannelOf(message.member);
        if (["play", "p", "search", "join"].includes(parsed.command.toLowerCase()) && !voice) {
          await message.reply("Join a voice channel first.");
          return;
        }
        const target = ["play", "p", "search", "join"].includes(parsed.command.toLowerCase())
          ? chooseRuntime(message.guild.id, voice.id, "auto")
          : findActiveRuntime(message.guild.id) || runtime;
        await runCommand(target, message, parsed.command, parsed.args);
      } catch (error) {
        await message.reply(`❌ ${error.message}`).catch(() => {});
      }
    } else {
      try {
        await runCommand(runtime, message, parsed.command, parsed.args);
      } catch (error) {
        await message.reply(`❌ ${error.message}`).catch(() => {});
      }
    }
  });

  client.on(Events.InteractionCreate, async interaction => {
    if (interaction.isButton()) {
      const parts = interaction.customId.split(":");
      if (parts[0] !== "music" || Number(parts[1]) !== spec.number || parts[2] !== interaction.guildId) return;
      const player = playerFor(runtime, interaction.guildId);
      if (!player) return interaction.reply({ content: "Player no longer exists.", flags: MessageFlags.Ephemeral });
      const action = parts[3];
      if (action === "pause") {
        player.pause(!player.paused);
        return interaction.reply({ content: player.paused ? "Paused." : "Resumed.", flags: MessageFlags.Ephemeral });
      }
      if (action === "skip") {
        player.skip();
        return interaction.reply({ content: "Skipped.", flags: MessageFlags.Ephemeral });
      }
      if (action === "leave") {
        await setAutoplayEnabled(runtime, interaction.guildId, false);
        await setVoiceChannelStatus(runtime, player, "").catch(error => logVoiceStatusError(runtime, player, error));
        runtime.manager.destroyPlayer(interaction.guildId);
        return interaction.reply({ content: `Music Bot ${runtime.number} left the voice channel.`, flags: MessageFlags.Ephemeral });
      }
      if (action === "leave") {
        await setAutoplayEnabled(runtime, interaction.guildId, false);
        await setVoiceChannelStatus(runtime, player, "").catch(error => logVoiceStatusError(runtime, player, error));
        runtime.manager.destroyPlayer(interaction.guildId);
        return interaction.reply({ content: `Music Bot ${runtime.number} left the voice channel.`, flags: MessageFlags.Ephemeral });
      }
      if (action === "autoplay") {
        const key = runtimeGuildKey(runtime, interaction.guildId);
        const enabled = !autoplayGuilds.has(key);
        await setAutoplayEnabled(runtime, interaction.guildId, enabled);
        return interaction.reply({
          content: `Autoplay ${enabled ? "enabled" : "disabled"}.`,
          flags: MessageFlags.Ephemeral
        });
      }
    }

    if (!interaction.isChatInputCommand()) return;
    const command = interaction.commandName;
    const voice = voiceChannelOf(interaction.member);
    const query = interaction.options.getString("query");
    const bot = interaction.options.getString("bot") || "auto";
    const amount = interaction.options.getInteger("amount");
    const mode = interaction.options.getString("mode");
    const args = [];
    await interaction.deferReply();
    await runCommand(runtime, interaction, command, args, { query, bot, amount, mode });
  });

  return runtime;
}

(async () => {
  const created = botSpecs.map(createRuntime);
  await Promise.all(created.map(r => r.client.login(r.token)));
  console.log(`All bots are logging in. Shared prefix: ${PREFIX}`);
  console.log("Auto selection is shared across the five bot clients.");
})().catch(error => {
  console.error("Startup failed:", error);
  process.exit(1);
});
