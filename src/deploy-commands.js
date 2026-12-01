require("dotenv").config();
const { REST, Routes, SlashCommandBuilder } = require("discord.js");
const { getBotCount } = require("./bot-config");

const botCount = getBotCount();
const commands = [
  new SlashCommandBuilder()
    .setName("play").setDescription("Search YouTube Music and play or queue a song")
    .addStringOption(o => o.setName("query").setDescription("Song, artist, or YouTube URL").setRequired(true))
    .addStringOption(o => o.setName("bot").setDescription("Choose a bot or let the system auto-select")
      .addChoices(
        { name: "Auto select", value: "auto" },
        ...Array.from({ length: botCount }, (_, index) => index + 1)
          .map(number => ({ name: `Bot ${number}`, value: String(number) }))
      )),
  new SlashCommandBuilder().setName("search").setDescription("Search YouTube Music and queue the first result")
    .addStringOption(o => o.setName("query").setDescription("Song name or artist").setRequired(true)),
  new SlashCommandBuilder().setName("join").setDescription("Join your voice channel"),
  new SlashCommandBuilder().setName("leave").setDescription("Leave voice and clear this bot's queue"),
  new SlashCommandBuilder().setName("pause").setDescription("Pause playback"),
  new SlashCommandBuilder().setName("resume").setDescription("Resume playback"),
  new SlashCommandBuilder().setName("skip").setDescription("Skip current track"),
  new SlashCommandBuilder().setName("stop").setDescription("Stop and clear queue"),
  new SlashCommandBuilder().setName("queue").setDescription("Show this bot's queue"),
  new SlashCommandBuilder().setName("nowplaying").setDescription("Show current track"),
  new SlashCommandBuilder().setName("volume").setDescription("Set volume")
    .addIntegerOption(o => o.setName("amount").setDescription("1 to 100").setMinValue(1).setMaxValue(100).setRequired(true)),
  new SlashCommandBuilder().setName("shuffle").setDescription("Shuffle this bot's queue"),
  new SlashCommandBuilder().setName("autoplay").setDescription("Find artist-based tracks when the queue ends")
    .addStringOption(o => o.setName("mode").setDescription("Turn autoplay on or off").setRequired(true)
      .addChoices({ name: "On", value: "on" }, { name: "Off", value: "off" })),
  new SlashCommandBuilder().setName("loop").setDescription("Set loop mode")
    .addStringOption(o => o.setName("mode").setDescription("Loop mode").setRequired(true)
      .addChoices({name:"Off",value:"none"},{name:"Track",value:"track"},{name:"Queue",value:"queue"})),
  new SlashCommandBuilder().setName("help").setDescription("Show music commands")
].map(c => c.toJSON());

const bots = Array.from({ length: botCount }, (_, index) => index + 1).map(n => ({
  token: process.env[`BOT${n}_TOKEN`],
  clientId: process.env[`BOT${n}_CLIENT_ID`],
  number: n
}));

(async () => {
  const rest = new REST({ version: "10" });
  for (const bot of bots) {
    if (!bot.token || !bot.clientId) {
      console.error(`Missing BOT${bot.number}_TOKEN or BOT${bot.number}_CLIENT_ID`);
      process.exitCode = 1;
      continue;
    }
    rest.setToken(bot.token);
    const route = process.env.GUILD_ID
      ? Routes.applicationGuildCommands(bot.clientId, process.env.GUILD_ID)
      : Routes.applicationCommands(bot.clientId);
    await rest.put(route, { body: commands });
    console.log(`Registered slash commands for Bot ${bot.number}`);
  }
})().catch(err => {
  console.error("Slash command deployment failed:", err);
  process.exit(1);
});
