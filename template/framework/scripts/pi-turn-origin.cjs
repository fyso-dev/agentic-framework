// Pi's driver does not tell its model the bot and conversation of this turn; bin/pi appends them.
const {origin} = require('./turn-origin.cjs');

const value = origin();
if (value) process.stdout.write(`OpenMausBot current conversation origin: ${JSON.stringify(value)}. When a project skill needs an OMB origin, these are this turn's exact bot and task IDs.`);
