import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { HostedayApiClient, HostedayApiError, SubscriptionPlan } from '../api/hostedayApiClient';
import { arabic, strings as t } from './i18n';
export class SubscriptionsPanel implements vscode.Disposable {
 private panel?: vscode.WebviewPanel;
 private plans: SubscriptionPlan[]=[];
 private busy=false;
 private until=0;
 constructor(private readonly api: HostedayApiClient) {}
 public show(): void {
  if(this.panel){this.panel.reveal();return;}
  const panel=vscode.window.createWebviewPanel('hostedaySubscriptions',t.title,vscode.ViewColumn.One,{enableScripts:true,localResourceRoots:[]});this.panel=panel;
  panel.onDidDispose(()=>{this.panel=undefined;});
  panel.webview.onDidReceiveMessage(async m=>{
   if(!m || typeof m!=='object')return;
   if(m.type==='login'){await vscode.commands.executeCommand('hosteday.signIn');return;}
   if(this.busy || Date.now()<this.until)return;
   if(m.type==='ready'||m.type==='refresh'){await this.load();return;}
   if(m.type!=='subscribe'||!this.plans.some(p=>p.id===m.id))return;
   this.busy=true;this.send({type:'busy',id:m.id});
   try{const url=await this.api.createSubscriptionCheckout(m.id);if(!await vscode.env.openExternal(vscode.Uri.parse(url)))throw new Error();}
   catch(e){if(e instanceof HostedayApiError && [404,409].includes(e.statusCode)){await this.load();this.send({type:'error',text:t.unavailable});}else this.failure(e,t.checkoutError);}
   finally{this.busy=false;this.send({type:'idle'});}
  });
  panel.webview.html=this.html();
 }
 private send(m:unknown):void{void this.panel?.webview.postMessage(m);}
 private async load():Promise<void>{this.busy=true;this.send({type:'loading'});try{this.plans=await this.api.listSubscriptionPlans();this.send({type:'plans',plans:this.plans});}catch(e){this.plans=[];this.failure(e,t.error);}finally{this.busy=false;this.send({type:'idle'});}}
 private failure(e:unknown,fallback:string):void{const status=e instanceof HostedayApiError?e.statusCode:0;if(e instanceof HostedayApiError && status===429)this.until=Date.now()+Math.max(1,e.retryAfterSeconds??30)*1000;this.send({type:'error',text:status===401?t.unauthorized:status===403?t.forbidden:status===429?t.rateLimit:fallback,login:status===401,until:this.until});}
 public dispose():void{this.panel?.dispose();}
 private html():string{const nonce=randomBytes(24).toString('hex');return `<!DOCTYPE html><html lang="${arabic?'ar':'en'}" dir="${arabic?'rtl':'ltr'}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">
 :root,body.vscode-dark,body.vscode-high-contrast{--primary:#18181b;--secondary:#27272a;--surface:#1f1f22;--surface-muted:#303034;--border:#3f3f46;--accent:#34d399;--accent-strong:#10b981;--text-accent:#18181b;--text-main:#f4f4f5;--text-muted:#d4d4d8;--scrollbar-thumb:#52525b}
 body.vscode-light,body.vscode-high-contrast-light{--primary:#e7e7e8;--secondary:#f1f3f6;--surface:#f4f5f8;--surface-muted:#e8ebf0;--border:#c6c6c6;--accent:#0dbd86;--accent-strong:#059669;--text-accent:#111827;--text-main:#171a20;--text-muted:#596273}
 html:has(body.vscode-light),html:has(body.vscode-high-contrast-light){--primary:#e7e7e8;--scrollbar-thumb:#94a3b8}html{background:var(--primary);scrollbar-color:var(--scrollbar-thumb) var(--primary)}
 body{font-family:var(--vscode-font-family);background:var(--primary);color:var(--text-main);padding:24px;max-width:1200px;margin:auto;scrollbar-color:var(--scrollbar-thumb) var(--primary)}header{display:flex;align-items:center;justify-content:space-between;gap:16px}h1{font-size:24px}p{color:var(--text-muted)}button{background:var(--accent);color:var(--text-accent);border:0;border-radius:4px;padding:10px 16px;cursor:pointer}button:hover:not(:disabled){background:var(--accent-strong)}button:disabled{opacity:.5}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:18px;margin-top:24px}article{padding:22px;border:1px solid var(--border);border-top:3px solid var(--accent);border-radius:8px;background:var(--surface);display:flex;flex-direction:column}article:hover{background:var(--surface-muted)}.price{font-size:26px;font-weight:600;color:var(--accent)}ul{line-height:2;flex:1;padding-inline-start:20px}#status{margin:20px 0;background:var(--secondary);color:var(--text-muted)}body:has(button:disabled) #status{color:var(--accent)}::selection{background:var(--accent);color:var(--text-accent)}::-webkit-scrollbar-track{background:var(--primary)}::-webkit-scrollbar-thumb{background:var(--scrollbar-thumb)}

 </style></head><body><header><div><h1>${t.title}</h1><p>${t.subtitle}</p></div><button id="refresh">${t.refresh}</button></header><div id="status" role="status" aria-live="polite"></div><button id="retry" hidden>${t.retry}</button><button id="login" hidden>${t.signIn}</button><main></main><script nonce="${nonce}">
 const t=${JSON.stringify(t).replace(/</g,'\\u003c')},api=acquireVsCodeApi(),main=document.querySelector('main'),status=document.getElementById('status'),retry=document.getElementById('retry'),login=document.getElementById('login'),refresh=document.getElementById('refresh');let busy=false,until=0;
 function controls(){document.querySelectorAll('button').forEach(b=>b.disabled=busy||Date.now()<until)}function send(type,id){api.postMessage({type,id})}function node(tag,text){const n=document.createElement(tag);n.textContent=text;return n}
 refresh.onclick=retry.onclick=()=>send('refresh');login.onclick=()=>send('login');
 window.addEventListener('message',({data:m})=>{if(m.type==='loading'){busy=true;main.replaceChildren();status.textContent=t.loading;retry.hidden=login.hidden=true}if(m.type==='plans'){main.replaceChildren();status.textContent=m.plans.length?'':t.empty;retry.hidden=login.hidden=true;m.plans.forEach(p=>{const card=node('article','');card.append(node('h2',p.name),node('p',p.description||''));let price;try{price=new Intl.NumberFormat('${arabic?'ar':'en'}',{style:'currency',currency:p.currency}).format(Number(p.yearly_price))}catch{price=p.yearly_price+' '+p.currency}const value=node('div',price+' / '+t.year);value.className='price';card.append(value);const list=node('ul','');p.features.slice(0,4).filter(f=>typeof f==='string').forEach(f=>list.append(node('li',f)));card.append(list);const b=node('button',t.subscribe);b.dataset.id=p.id;b.onclick=()=>{if(busy)return;busy=true;b.textContent=t.loading;controls();send('subscribe',p.id)};card.append(b);main.append(card)})}if(m.type==='busy')busy=true;if(m.type==='error'){status.textContent=m.text;retry.hidden=!!m.login;login.hidden=!m.login;until=m.until||0}if(m.type==='idle'){busy=false;document.querySelectorAll('[data-id]').forEach(b=>b.textContent=t.subscribe)}controls()});setInterval(controls,1000);send('ready');
 </script></body></html>`;}
}
