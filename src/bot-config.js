const DEFAULT_BOT_COUNT = 5;
const MAX_BOT_COUNT = 24;

function getBotCount() {
  const configuredCount = process.env.BOT_COUNT;
  if (configuredCount === undefined || configuredCount.trim() === "") {
    return DEFAULT_BOT_COUNT;
  }

  const count = Number(configuredCount);
  if (!Number.isInteger(count) || count < 1 || count > MAX_BOT_COUNT) {
    throw new Error(`BOT_COUNT must be an integer from 1 to ${MAX_BOT_COUNT}.`);
  }
  return count;
}

module.exports = { getBotCount, MAX_BOT_COUNT };
