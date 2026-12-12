import type { App, Extension } from "../api/types";

// Extension pages that own a permanent primary-navigation slot. The page remains the
// extension's existing overview route; this registry only reserves its presentation.
const PRIMARY_EXTENSION_PAGES: Record<string, string> = { biz: "overview" };

export function isPrimaryExtensionPage(extensionId: string, pageId: string): boolean {
  return PRIMARY_EXTENSION_PAGES[extensionId] === pageId;
}

export function isPrimaryExtension(extensionId: string): boolean {
  return Object.hasOwn(PRIMARY_EXTENSION_PAGES, extensionId);
}

/** Apps supplied by a primary extension are represented by that extension's primary page. */
export function reservedAppIds(extensions: Extension[]): Set<string> {
  return new Set(["omb", ...extensions.filter((extension) => isPrimaryExtension(extension.id)).flatMap((extension) => extension.apps)]);
}

export function withoutReservedApps<T extends Pick<App, "id">>(apps: T[], extensions: Extension[]): T[] {
  const reserved = reservedAppIds(extensions);
  return apps.filter((app) => !reserved.has(app.id));
}
