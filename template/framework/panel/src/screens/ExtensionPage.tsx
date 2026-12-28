import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { localized } from '../lib/i18n';
import type { Theme } from '../lib/theme';
/** `beside`: a column of the agent's conversation instead of a screen of its own. */
export function ExtensionPage({extensionId,pageId,theme,beside=false}:Readonly<{extensionId:string;pageId:string;theme:Theme;beside?:boolean}>) {
  const Box = beside ? 'aside' : 'main';
  const frame = useRef<HTMLIFrameElement>(null);
  // SDK pages opt into live messages; plain HTML extensions keep URL-based reloads.
  const pageKey = `${extensionId}/${pageId}`;
  const [channel, setChannel] = useState<{key:string; initial:Theme} | null>(null);
  const sendTheme = () => frame.current?.contentWindow?.postMessage({type:'fyso-panel-theme',theme},location.origin);
  useEffect(() => {
    const ready = (event:MessageEvent) => {
      if(event.origin===location.origin && event.source===frame.current?.contentWindow &&
         event.data?.type==='fyso-panel-theme-ready') {
        const initial = new URL(frame.current!.src).searchParams.get('theme');
        setChannel({key:pageKey,initial:initial==='dark'?'dark':'light'});
        sendTheme();
      }
    };
    addEventListener('message',ready);
    sendTheme();
    return () => removeEventListener('message',ready);
  },[theme,pageKey]);
  const {t,i18n}=useTranslation();
  const {extensions}=useStore();
  const page=extensions.data?.find(ext=>ext.id===extensionId)?.pages?.find(p=>p.id===pageId);
  if (extensions.status==='loading') return <Box className="page"><output>{t('extensionPage.loading')}</output></Box>;
  if (!page?.url.startsWith(`/extensions/${extensionId}/panel/`)) return <Box className="page"><p role="alert">{t('extensionPage.missing')}</p></Box>;
  const url=new URL(page.url,location.origin);
  if(url.origin!==location.origin)return <Box className="page"><p role="alert">{t('extensionPage.missing')}</p></Box>;
  url.searchParams.set('lang',i18n.language);url.searchParams.set('theme',channel?.key===pageKey?channel.initial:theme);url.searchParams.set('page',page.id);
  const name=localized(i18n.language,page.name,page.name_i18n);
  return <Box className={beside ? 'agent-beside' : 'extension-page'} aria-label={beside ? name : undefined}><iframe ref={frame} onLoad={sendTheme} className="extension-frame" title={name} src={url.pathname+url.search} /></Box>;
}
