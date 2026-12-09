import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { desktopHost } from "../lib/desktopHost";
import { useStore } from "../store";

type Identity = { authenticated: boolean; username: string; name: string; email?: string; providerId: string };

/**
 * The authority is the environment's one sign-in (D115), never browser storage or project config:
 * the native login service, or the managed-access extension (Fyso Business) whose identity the
 * gateway reports in the same shape, with the email when there is one. A changed identity reloads.
 */
export function SessionMenu() {
  const { t } = useTranslation();
  const mock = useStore().mock;
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const loggingOut = useRef(false);
  const previous = useRef<string | null>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (menu.current?.open && !event.composedPath().includes(menu.current)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  useEffect(() => {
    if (mock) return;
    const controller = new AbortController();
    let pending = false;
    let recovering = false;
    const expired = async () => {
      if (recovering || loggingOut.current || controller.signal.aborted) return;
      recovering = true;
      await desktopHost()?.recoverSession?.().catch(() => undefined);
      if (!loggingOut.current && !controller.signal.aborted) window.location.reload();
    };
    const refresh = async () => {
      if (pending || loggingOut.current || document.hidden) return;
      pending = true;
      try {
        const response = await fetch("/api/session", { credentials: "same-origin", cache: "no-store", signal: controller.signal });
        if (response.status === 401) { void expired(); return; }
        if (response.status === 403) { window.location.reload(); return; }
        if (!response.ok) { setError(true); return; }
        const { auth } = await response.json() as { auth: Identity };
        if (controller.signal.aborted) return;
        if (!auth.authenticated) { void expired(); return; }
        const key = `${auth.providerId}:${auth.username}`;
        // A different browser session must not reuse the previous user's panel state.
        if (previous.current !== null && previous.current !== key) { window.location.reload(); return; }
        previous.current = key;
        setIdentity(auth); setError(false);
      } catch { if (!controller.signal.aborted) setError(true); }
      finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("fyso-session-expired", expired);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort(); window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("fyso-session-expired", expired);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [mock]);
  if (mock) return null;
  async function logout() {
    loggingOut.current = true;
    setBusy(true); setError(false);
    try {
      const response = await fetch("/api/session/logout", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!response.ok && response.status !== 401) throw Error();
      window.location.reload();
    } catch { loggingOut.current = false; setBusy(false); setError(true); }
  }
  return <div className="session-menu">
    {identity && <details ref={menu} onKeyDown={(event) => {
      if (event.key === "Escape" && event.currentTarget.open) {
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }
    }}>
      <summary className="btn btn-sm btn-ghost" title={identity.email || identity.username}>
        <span>{identity.name || identity.email || identity.username}</span>
        <span className="session-chevron" aria-hidden="true" />
      </summary>
      <div className="session-dropdown">
        {identity.email && <span className="session-email">{identity.email}</span>}
        <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void logout()}>{t("session.logout")}</button>
        {error && <span role="status">{t("session.unavailable")}</span>}
      </div>
    </details>}
    {!identity && error && <span role="status">{t("session.unavailable")}</span>}
  </div>;
}
