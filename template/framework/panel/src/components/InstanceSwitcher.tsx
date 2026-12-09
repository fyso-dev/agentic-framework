import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../store";
import { switcherItems, switcherRequest, type SwitcherItem } from "../lib/instanceSwitcher";
import { canOpen, hostList, type DesktopHost, type HostList } from "../lib/desktopHost";

/**
 * Menu beside the brand that jumps to another instance (D94). It appears only when an
 * installed extension declares a switcher and its list answers with at least one other
 * instance; any failure leaves the top bar as it was. Inside the Fyso desktop app the top bar
 * shows HostSwitcher instead (D102).
 */
export function InstanceSwitcher() {
  return <ExtensionSwitcher />;
}

function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return { open, setOpen, ref };
}

function Menu(props: { label: string; title: string; name?: string; open: boolean; setOpen: (open: boolean) => void; menuRef: React.RefObject<HTMLDivElement | null>; onOpen?: () => void; children: ReactNode }) {
  return (
    <div ref={props.menuRef} className="switcher">
      <button type="button" className={props.name ? "switcher-name" : "icon-btn switcher-btn"} aria-haspopup="true" aria-expanded={props.open}
        aria-label={props.name ? `${props.name} · ${props.title}` : props.title} title={props.title} onClick={() => { if (!props.open) props.onOpen?.(); props.setOpen(!props.open); }}>
        {props.name && <span className="brand-name">{props.name}</span>}
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 10l5 5 5-5" />
        </svg>
      </button>
      {props.open && (
        <nav className="menu switcher-menu" aria-label={props.label}>
          <span className="label">{props.label}</span>
          {props.children}
        </nav>
      )}
    </div>
  );
}

/** Inside the desktop app: the project name opens the app's environments and "new" (D102). */
export function HostSwitcher({ host, name }: { host: DesktopHost; name?: string }) {
  const { t } = useTranslation();
  const { open, setOpen, ref } = useMenu();
  const [list, setList] = useState<HostList>({ items: [], canCreate: false });
  const [opening, setOpening] = useState<string | null>(null);
  const load = useCallback(() => {
    host.environments().then((data) => setList(hostList(data)), () => setList({ items: [], canCreate: false }));
  }, [host]);
  useEffect(load, [load]);

  if (!list.items.length && !list.canCreate) return name ? <span className="brand-name">{name}</span> : null;
  const go = (id: string) => {
    setOpening(id);
    // On success the app loads the other environment's panel in this window.
    host.open(id).catch(() => undefined).finally(() => { setOpening(null); load(); });
  };
  return (
    <Menu label={t("top.environments")} title={t("top.switchEnvironment")} name={name} open={open} setOpen={setOpen} menuRef={ref} onOpen={load}>
      <ul>
        {list.items.map((item) => {
          const note = opening === item.id ? t("top.envOpening") : item.state === "running" || item.current ? null : t(`top.envState.${item.state}`);
          return (
            <li key={item.id}>
              <button type="button" className="switcher-item" aria-current={item.current ? "page" : undefined}
                disabled={!canOpen(item) || opening !== null} onClick={() => go(item.id)}>
                <span className="grow">{item.name}</span>
                {note && <span className="mute">{note}</span>}
                {item.current && <span aria-hidden="true">✓</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {host.home && (
        <button type="button" className="switcher-item" onClick={() => { setOpen(false); void host.home?.().catch(() => undefined); }}>
          <span className="grow">{t("top.allEnvironments")}</span>
        </button>
      )}
      {list.canCreate && (
        <button type="button" className="switcher-item switcher-create" onClick={() => { setOpen(false); void host.create().catch(() => undefined); }}>
          <span aria-hidden="true">+</span>
          <span className="grow">{t("top.newEnvironment")}</span>
        </button>
      )}
    </Menu>
  );
}

function ExtensionSwitcher() {
  const { t } = useTranslation();
  const s = useStore();
  const source = s.mock ? undefined : (s.extensions.data ?? []).find((ext) => ext.switcher)?.switcher?.url;
  const [items, setItems] = useState<SwitcherItem[]>([]);
  const { open, setOpen, ref } = useMenu();

  useEffect(() => {
    if (!source) { setItems([]); return; }
    const controller = new AbortController();
    const here = window.location.href;
    let request: ReturnType<typeof switcherRequest>;
    try { request = switcherRequest(source, here); } catch { return; }
    fetch(request.url, { credentials: request.credentials, cache: "no-store", signal: controller.signal, headers: { Accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (!controller.signal.aborted) setItems(switcherItems(data, here)); })
      .catch(() => { if (!controller.signal.aborted) setItems([]); });
    return () => controller.abort();
  }, [source]);

  if (!items.some((item) => !item.current)) return null;
  return (
    <Menu label={t("top.instances")} title={t("top.switchInstance")} open={open} setOpen={setOpen} menuRef={ref}>
      <ul>
        {items.map((item) => (
          <li key={item.url}>
            <a href={item.url} aria-current={item.current ? "page" : undefined}>
              <span className="grow">{item.name}</span>
              {item.current && <span aria-hidden="true">✓</span>}
            </a>
          </li>
        ))}
      </ul>
    </Menu>
  );
}
