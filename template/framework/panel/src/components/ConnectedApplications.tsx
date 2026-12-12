import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppCatalog, ConnectedApps } from '../api/connectors';
import { appConnectors, type AppGrant, type AppLevel } from '../lib/connector-catalog';
import { href } from '../lib/router';
import { useStore } from '../store';
import { useDaguAction } from '../lib/useDaguAction';
import { base64Utf8 } from '../lib/team';
import { ConnectorLogo } from './ConnectorLogo';

// Account authorization and per-bot grants are separate native OMB contracts.
type Profile=AppGrant & {botId:string;revision:string};
export function ConnectedApplications({botId,catalog,accounts,loading,failed,onRefresh}:{
  botId?:string; catalog?:AppCatalog; accounts?:ConnectedApps;
  loading:boolean; failed:boolean; onRefresh:()=>Promise<void>;
}) {
  const {t}=useTranslation(),s=useStore();
  const action=useDaguAction<Profile&{planId?:string;applied?:boolean}>(s.backend,'fyso-app-access','RESULT');
  const generation=useRef(0);
  const [profile,setProfile]=useState<Profile>(),[changes,setChanges]=useState<Record<string,AppLevel>>({}),[plan,setPlan]=useState<string>(),[saved,setSaved]=useState(false);
  const busy=action.phase==='running';
  useEffect(()=>{const current=++generation.current;setProfile(undefined);setChanges({});setPlan(undefined);setSaved(false);if(botId&&!s.mock)void action.start({OP:'read',BOT_ID:botId}).then(result=>{if(current===generation.current&&result)setProfile(result);});return()=>{generation.current++;};},[botId,s.mock]);
  async function preview() {
    if(!profile||!botId)return;const current=generation.current;
    const result=await action.start({OP:'plan',BOT_ID:botId,REVISION:profile.revision,CHANGES_B64:base64Utf8(JSON.stringify(changes))});
    if(current===generation.current&&result?.planId)setPlan(result.planId);
  }
  async function apply() {
    if(!plan||!botId)return;const current=generation.current;
    const result=await action.start({OP:'apply',PLAN_ID:plan});
    if(current!==generation.current||!result?.applied)return;
    setPlan(undefined);setChanges({});setSaved(true);
    const fresh=await action.start({OP:'read',BOT_ID:botId});if(current===generation.current)setProfile(fresh);
  }
  async function refresh() {
    void onRefresh();setPlan(undefined);setChanges({});setSaved(false);
    if(botId){const current=generation.current;setProfile(undefined);const fresh=await action.start({OP:'read',BOT_ID:botId});if(current===generation.current)setProfile(fresh);}
  }
  const services=appConnectors(catalog,accounts,profile).filter(app=>app.saved||app.available);
  const changesAvailable=Object.entries(changes).every(([slug,value])=>value==='off'||services.some(app=>app.slug===slug&&app.available));
  return <section className="bot-connected-apps" aria-label={t('botConnectors.appsTitle')}>
    <h3>{t('botConnectors.appsTitle')}</h3>

    {!botId&&<p className="hint">{t('botConnectors.saveBotFirst')}</p>}
    {action.phase==='failed'&&<p role="alert" className="field-err">{t('botConnectors.permissionsFailed')}</p>}
    {saved&&<p role="status" className="hint">{t('botConnectors.permissionsSaved')}</p>}
    {loading&&<p role="status" className="hint">{t('common.loading')}</p>}
    {failed&&<p role="alert" className="field-err">{t('botConnectors.appsFailed')}</p>}
    {!loading&&<>
      {accounts?.credentialStore==='unavailable'&&<p role="alert">{t('connectors.failed.accounts')}</p>}
      {accounts?.configured===false&&accounts.credentialStore!=='unavailable'&&<p className="hint">{t('connectors.setupRequired')}</p>}
      {accounts?.inventoryComplete===false&&<p role="status" className="hint">{t('connectors.partialAccounts')}</p>}
      {accounts?.configured&&accounts.inventoryComplete!==false&&!services.length&&<p className="hint">{t('botConnectors.noApps')}</p>}
      <div className="bot-app-grid">{services.map(app=><div className="bot-app-card" key={app.id}>
        <div className="grow"><p className="connector-app-title" style={{fontWeight:700}}><ConnectorLogo logo={app.logo} label={app.label}/><span>{app.label}</span></p>
          <p className="hint">{t(`connectors.${app.status}`)}</p>
        </div>
        <label className="field"><span className="sr-only">{t('botConnectors.appAccess',{name:app.label})}</span><select className="select" aria-label={t('botConnectors.appAccess',{name:app.label})} value={profile?changes[app.slug]||app.capability.level:'unknown'} disabled={!profile||busy||!!plan||!!s.mock} onChange={event=>{setChanges(previous=>({...previous,[app.slug]:event.target.value as AppLevel}));setSaved(false);}}><option value="unknown" disabled>{t('connectors.unverifiedShort')}</option><option value="off">{t('botConnectors.level.off')}</option><option value="read" disabled={!app.available}>{t('botConnectors.level.read')}</option><option value="write" disabled={!app.available}>{t('botConnectors.level.write')}</option></select>{Array.isArray(app.capability.tools)&&<small className="hint">{t('botConnectors.preserveTools')}</small>}</label>
      </div>)}</div>
    </>}
    {Object.keys(changes).length>0&&<div className="connector-preview"><p className="hint">{t(plan?'botConnectors.reviewAppPermissions':'botConnectors.appChangeHint')}</p><ul>{Object.entries(changes).map(([slug,value])=><li key={slug}>{services.find(app=>app.slug===slug)?.label||slug}: {t(`botConnectors.level.${value}`)}</li>)}</ul><div className="connector-actions">{plan?<button className="btn btn-pri" type="button" disabled={busy||loading||!changesAvailable} onClick={()=>void apply()}>{t('botConnectors.applyPermissions')}</button>:<button className="btn btn-pri" type="button" disabled={busy||!profile||loading||!changesAvailable} onClick={()=>void preview()}>{t('botConnectors.previewPermissions')}</button>}<button className="btn btn-soft" type="button" disabled={busy} onClick={()=>{setPlan(undefined);setChanges({});}}>{t('common.cancel')}</button></div></div>}
    <div className="connector-actions">
      <button className="icon-btn" type="button" disabled={loading||busy} onClick={()=>void refresh()}><span aria-hidden="true">↻</span><span className="sr-only">{t('botConnectors.refreshApps')}</span></button>
      <a className="btn btn-soft" href={href.connectors} target="_blank" rel="noopener noreferrer">{t('botConnectors.manageApps')} ↗</a>
    </div>
    <details className="connector-help"><summary>{t('botConnectors.permissionsHelp')}</summary><p className="hint">{t('botConnectors.appPermissionsHint')}</p></details>
  </section>;
}
