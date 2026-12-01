import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { HostedayApiClient, HostedayApiError, SubscriptionPlan } from '../api/hostedayApiClient';
import { strings as t } from './i18n';
import { extensionErrorReporter } from '../errors/errorReporter';

function isAbortError(error: unknown): boolean {
 return error instanceof Error && error.name === 'AbortError';
}

export class SubscriptionsPanel implements vscode.Disposable {
 private panel?: vscode.WebviewPanel;
 private plans: SubscriptionPlan[]=[];
 private busy=false;
 private until=0;
 private readonly activeRequests = new Set<AbortController>();
 constructor(private readonly api: HostedayApiClient) {}
 public show(): void {
  if(this.panel){this.panel.reveal();return;}
  const panel=vscode.window.createWebviewPanel('hostedaySubscriptions',t.title,vscode.ViewColumn.One,{enableScripts:true,localResourceRoots:[]});this.panel=panel;
  panel.onDidDispose(()=>{this.panel=undefined;this.abortRequests();});
  panel.webview.onDidReceiveMessage(async m=>{
   try{
   if(!m || typeof m!=='object')return;
   if(m.type==='login'){await vscode.commands.executeCommand('hosteday.signIn');return;}
   if(m.type==='ready'&&(this.busy||Date.now()<this.until)){this.send({type:'plans',plans:this.plans});this.send({type:this.busy?'loading':'idle'});return;}
   if(this.busy || Date.now()<this.until)return;
   if(m.type==='ready'||m.type==='refresh'){await this.load();return;}
   if(m.type!=='subscribe'||!this.plans.some(p=>p.id===m.id))return;
   this.busy=true;this.send({type:'busy',id:m.id});
   const controller=this.createRequestController();
   try{const url=await this.api.createSubscriptionCheckout(m.id,controller.signal);if(controller.signal.aborted)return;if(!await vscode.env.openExternal(vscode.Uri.parse(url)))throw new Error();}
   catch(e){if(controller.signal.aborted||isAbortError(e))return;if(e instanceof HostedayApiError && [404,409].includes(e.statusCode)){extensionErrorReporter.log(e,'create subscription checkout');await this.load();this.send({type:'error',text:t.unavailable});}else this.failure(e,t.checkoutError,'create subscription checkout');}
   finally{this.activeRequests.delete(controller);if(!controller.signal.aborted){this.busy=false;this.send({type:'idle'});}}
   }catch(error){if(!isAbortError(error))this.failure(error,t.error,'handle subscription action');}
  });
  panel.webview.html=this.html();
 }
 private send(m:unknown):void{void this.panel?.webview.postMessage(m);}
 private async load():Promise<void>{this.busy=true;this.send({type:'loading'});const controller=this.createRequestController();try{this.plans=await this.api.listSubscriptionPlans(controller.signal);if(!controller.signal.aborted)this.send({type:'plans',plans:this.plans});}catch(e){if(!controller.signal.aborted&&!isAbortError(e)){this.plans=[];this.failure(e,t.error,'load subscription plans');}}finally{this.activeRequests.delete(controller);if(!controller.signal.aborted){this.busy=false;this.send({type:'idle'});}}}
 private failure(e:unknown,fallback:string,operation:string):void{extensionErrorReporter.log(e,operation);const status=e instanceof HostedayApiError?e.statusCode:0;if(e instanceof HostedayApiError && status===429)this.until=Date.now()+Math.max(1,e.retryAfterSeconds??30)*1000;this.send({type:'error',text:status===401?t.unauthorized:status===403?t.forbidden:status===429?t.rateLimit:fallback,login:status===401,until:this.until});}
 private createRequestController():AbortController{const controller=new AbortController();this.activeRequests.add(controller);return controller;}
 private abortRequests():void{for(const controller of this.activeRequests)controller.abort();this.activeRequests.clear();this.busy=false;}
 public dispose():void{this.abortRequests();this.panel?.dispose();}
 private html():string{const nonce=randomBytes(24).toString('hex');return `<!DOCTYPE html><html lang="en" dir="ltr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">
 :root,body.vscode-dark,body.vscode-high-contrast{--primary:#18181b;--secondary:#27272a;--surface:#1f1f22;--surface-muted:#303034;--border:#3f3f46;--accent:#34d399;--accent-strong:#10b981;--text-accent:#18181b;--text-main:#f4f4f5;--text-muted:#d4d4d8;--scrollbar-thumb:#52525b}
 body.vscode-light,body.vscode-high-contrast-light{--primary:#e7e7e8;--secondary:#f1f3f6;--surface:#f4f5f8;--surface-muted:#e8ebf0;--border:#c6c6c6;--accent:#0dbd86;--accent-strong:#059669;--text-accent:#111827;--text-main:#171a20;--text-muted:#596273}
 html:has(body.vscode-light),html:has(body.vscode-high-contrast-light){--primary:#e7e7e8;--scrollbar-thumb:#94a3b8}html{background:var(--primary);scrollbar-color:var(--scrollbar-thumb) var(--primary)}
*{box-sizing:border-box}html,body{width:100%;min-width:0;overflow-x:hidden}body{font-family:var(--vscode-font-family);background:var(--primary);color:var(--text-main);padding:24px;max-width:1200px;margin:auto;scrollbar-color:var(--scrollbar-thumb) var(--primary)}header{display:flex;align-items:center;justify-content:space-between;gap:16px;min-width:0}header>div{min-width:0;overflow-wrap:anywhere}header button{flex:none}h1{font-size:24px}p{color:var(--text-muted);overflow-wrap:anywhere}button{background:var(--accent);color:var(--text-accent);border:0;border-radius:4px;padding:10px 16px;cursor:pointer}button:hover:not(:disabled){background:var(--accent-strong)}button:disabled{opacity:.5}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:18px;margin-top:24px;width:100%;min-width:0}article{min-width:0;padding:22px;border:1px solid var(--border);border-top:3px solid var(--accent);border-radius:8px;background:var(--surface);display:flex;flex-direction:column;overflow-wrap:anywhere}article:hover{background:var(--surface-muted)}.price{font-size:26px;font-weight:600;color:var(--accent);overflow-wrap:anywhere}ul{line-height:2;flex:1;padding-inline-start:20px;min-width:0}li{text-align:left;overflow-wrap:anywhere}#status{margin:20px 0;background:var(--secondary);color:var(--text-muted);overflow-wrap:anywhere}body:has(button:disabled) #status{color:var(--accent)}::selection{background:var(--accent);color:var(--text-accent)}::-webkit-scrollbar-track{background:var(--primary)}::-webkit-scrollbar-thumb{background:var(--scrollbar-thumb)}@media(max-width:680px){body{padding:16px}main{grid-template-columns:minmax(0,1fr)}header{align-items:flex-start}h1{font-size:21px}}

 </style></head><body><header><div><h1>${t.title}</h1><p>${t.subtitle}</p></div><button id="refresh">${t.refresh}</button></header><div id="status" role="status" aria-live="polite"></div><button id="retry" hidden>${t.retry}</button><button id="login" hidden>${t.signIn}</button><main></main><script nonce="${nonce}">
 const t=${JSON.stringify(t).replace(/</g,'\\u003c')},api=acquireVsCodeApi(),main=document.querySelector('main'),status=document.getElementById('status'),retry=document.getElementById('retry'),login=document.getElementById('login'),refresh=document.getElementById('refresh');let busy=false,until=0;
 function controls(){document.querySelectorAll('button').forEach(b=>b.disabled=busy||Date.now()<until)}function send(type,id){api.postMessage({type,id})}function node(tag,text){const n=document.createElement(tag);n.textContent=text;return n}
 refresh.onclick=retry.onclick=()=>send('refresh');login.onclick=()=>send('login');
 window.addEventListener('message',({data:m})=>{if(m.type==='loading'){busy=true;main.replaceChildren();status.textContent=t.loading;retry.hidden=login.hidden=true}if(m.type==='plans'){main.replaceChildren();status.textContent=m.plans.length?'':t.empty;retry.hidden=login.hidden=true;m.plans.forEach(p=>{const card=node('article','');card.append(node('h2',p.name),node('p',p.description||''));let price;try{price=new Intl.NumberFormat('en',{style:'currency',currency:p.currency}).format(Number(p.yearly_price))}catch{price=p.yearly_price+' '+p.currency}const value=node('div',price+' / '+t.year);value.className='price';card.append(value);const list=node('ul','');p.features.slice(0,4).filter(f=>typeof f==='string').forEach(f=>{const item=node('li',f);item.dir='ltr';list.append(item)});card.append(list);const b=node('button',t.subscribe);b.dataset.id=p.id;b.onclick=()=>{if(busy)return;busy=true;b.textContent=t.loading;controls();send('subscribe',p.id)};card.append(b);main.append(card)})}if(m.type==='busy')busy=true;if(m.type==='error'){status.textContent=m.text;retry.hidden=!!m.login;login.hidden=!m.login;until=m.until||0}if(m.type==='idle'){busy=false;document.querySelectorAll('[data-id]').forEach(b=>b.textContent=t.subscribe)}controls()});setInterval(controls,1000);send('ready');
 </script></body></html>`;}
}
