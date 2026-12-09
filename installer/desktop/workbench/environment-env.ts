import { join } from "node:path";

export function environmentEnv(dir: string, home: string): Record<string, string> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    FYSO_HOME: home,
    FYSO_LANG: "en",
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_DATA_HOME: join(dir, "data"),
    XDG_STATE_HOME: join(dir, "state"),
    XDG_CACHE_HOME: join(dir, "cache"),
    ...(process.platform === "win32" ? { LOCALAPPDATA: join(dir, "local-app-data") } : {}),
    MISE_DATA_DIR: process.env.MISE_DATA_DIR || join(dir, "data", "mise"),
    MISE_CONFIG_DIR: join(dir, "config", "mise"),
    MISE_STATE_DIR: join(dir, "state", "mise"),
    MISE_CACHE_DIR: join(dir, "cache", "mise"),
    // Dagu's installer tasks must keep the sandbox paths, including the key used by setup.
    DAGU_ENV_PASSTHROUGH_PREFIXES: [
      "XDG_", "MISE_DATA_DIR", "MISE_CONFIG_DIR", "MISE_STATE_DIR", "MISE_CACHE_DIR",
      "SOPS_AGE_KEY_FILE", "MISE_SOPS_AGE_KEY_FILE",
      "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_HOME", "PI_CODING_AGENT_DIR",
    ].join(","),
    SOPS_AGE_KEY_FILE: join(home, "age.txt"),
    MISE_SOPS_AGE_KEY_FILE: join(home, "age.txt"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}
