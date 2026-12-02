// Whether new environments run OpenMausBot and Dagu confined to their folder (D93).
// Off since D103: the template's mise.toml sets FYSO_CONFINE = "off", so an environment's
// agents run with the person's own access and see their own engine logins (the macOS
// Keychain included). To turn it back on, set CONFINED_BY_DEFAULT and the template's
// FYSO_CONFINE = "strict" together: the preflight then asks for the sandbox's prerequisites
// and the AI engine step for credential files and "Conectar Claude" again.
// Native Windows has no agent sandbox either way.

export const CONFINED_BY_DEFAULT = false;

export function environmentsConfined(platform: NodeJS.Platform, confined: boolean = CONFINED_BY_DEFAULT): boolean {
  return confined && platform !== "win32";
}
