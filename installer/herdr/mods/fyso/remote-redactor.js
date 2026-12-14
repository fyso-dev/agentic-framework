// Node resolves this when installing the mod. The installed copy holds the resulting literal.
import { envSecrets, redactor } from "./redactor.js";

export const REDACTOR = `\n${envSecrets.toString()}\n${redactor.toString()}\n`;
