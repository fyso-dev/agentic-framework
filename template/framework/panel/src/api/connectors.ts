// Native OMB connector API through the project's authenticated, restricted gateway.
export type NativeServer={name:string;enabled:boolean;auth?:string;type?:string;url?:string;headerKeys?:string[];envKeys?:string[];offFor?:string[];bot?:string;managedBy?:string};
// Official hosted MCP entries shipped in OMB 0.1.141's PluginsPanel.
export const directMcp=[
  {id:'whop',label:'Whop',url:'https://mcp.whop.com/mcp'},
  {id:'agentcard',label:'Agentcard',url:'https://mcp.agentcard.sh/mcp'},
] as const;
export type AppCard={slug:string;label:string;blurb:string;logo?:string|null};
export type AppCatalog={configured:boolean;cards:AppCard[];source:string;pagination?:{complete:boolean}};
export type Account={id:string;alias?:string;status:string};
export type AppState={connected:boolean;pending?:boolean;accounts?:Account[]};
export type ConnectedApps={configured:boolean;services:Record<string,AppState>;inventoryComplete?:boolean;credentialStore?:string};
export type Probe={ok:boolean;tools?:{name:string;description?:string}[];auth?:string;reason?:string};
export type SignIn={flowId:string;phase:string;authorizationUrl?:string|null;pasteBack?:boolean};
export type ServerInput={name:string;type?:'http'|'sse';url?:string;command?:string;args?:string[];headers?:Record<string,string>};
export class ConnectorError extends Error {
  readonly status:number;
  constructor(status:number){
    super(`Connector API: ${status}`);
    this.status=status;
  }
}
async function request<T>(route:string,method='GET',body?:unknown):Promise<T> {
  const response=await fetch(`api/omb/${route}`,{method,credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401)window.dispatchEvent(new Event('fyso-session-expired'));
  // Never display arbitrary provider error bodies: they can contain credentials.
  if(!response.ok)throw new ConnectorError(response.status);
  return response.json() as Promise<T>;
}
async function manage(name:string,method:string,body?:unknown):Promise<void> {
  const response=await fetch(`/api/connectors/mcp${name?'/'+encodeURIComponent(name):''}`,{method,credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401)window.dispatchEvent(new Event('fyso-session-expired'));
  if(!response.ok)throw new ConnectorError(response.status);
  const result=await response.json();
  if(result?.saved!==true||result?.active!==true)throw Error('MCP management was not confirmed');
}
const server=(name:string)=>`mcp/servers/${encodeURIComponent(name)}`;
export const connectors={
  catalog:async()=>{
    const catalog=await request<AppCatalog>('connectors/catalog');
    if(!Array.isArray(catalog?.cards)||typeof catalog.configured!=='boolean')throw Error('Invalid app catalog');
    return catalog;
  },
  connected:async()=>{
    const accounts=await request<ConnectedApps>('connectors/connected');
    if(!accounts?.services||typeof accounts.services!=='object'||Array.isArray(accounts.services)||typeof accounts.configured!=='boolean')
      throw Error('Invalid account inventory');
    return accounts;
  },
  authorizeApp:(slug:string,alias:string)=>request<{url:string}>(`connectors/${encodeURIComponent(slug)}/authorize`,'POST',{alias}),
  removeAccount:(slug:string,id:string)=>request(`connectors/${encodeURIComponent(slug)}/accounts/${encodeURIComponent(id)}`,'DELETE'),
  servers:async()=>{
    const result=await request<{servers:NativeServer[]}>('mcp/servers');
    if(!Array.isArray(result?.servers))throw Error('Invalid MCP inventory');
    return result;
  },
  create:(input:ServerInput)=>manage('', 'POST',input),
  test:async(name:string)=>{
    const result=await request<Probe>(`${server(name)}/test`,'POST',{});
    if(typeof result?.ok!=='boolean'||result.ok&&!Array.isArray(result.tools))throw Error('Invalid MCP test result');
    return result;
  },
  enable:(name:string,enabled:boolean)=>manage(name,'PATCH',{enabled}),
  remove:(name:string)=>manage(name,'DELETE'),
  signIn:(name:string)=>request<{auth:SignIn}>(`${server(name)}/sign-in`,'POST',{}),
  signInStatus:(name:string,id:string)=>request<{auth:SignIn}>(`${server(name)}/sign-in/${encodeURIComponent(id)}`),
  cancelSignIn:(name:string,id:string)=>request(`${server(name)}/sign-in/${encodeURIComponent(id)}`,'DELETE'),
  completeSignIn:(name:string,id:string,callbackUrl:string)=>request<{auth:SignIn}>(`${server(name)}/sign-in/${encodeURIComponent(id)}`,'POST',{callbackUrl}),
};
