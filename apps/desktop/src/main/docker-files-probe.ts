import { app, BrowserWindow } from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DockerFilesWindow } from './docker-files-window';
import type { SenderLike } from './console-hub';
import type { SshProfileDTO } from '@ivm/shared';

app.setPath('userData', mkdtempSync(join(tmpdir(),'ivm-docker-probe-')));
app.disableHardwareAcceleration();
const watchdog = setTimeout(() => { console.error('Native Docker files window timed out'); app.exit(1); }, 30000);
async function run() {
  await app.whenReady();
  const main = new BrowserWindow({show:false});
  const server: SshProfileDTO = {id:'probe',name:'Probe',host:'localhost',username:'probe',port:22,authType:'key',hasSecret:false,hasPassphrase:false,hostKeyStatus:'trusted',createdAt:'',updatedAt:''};
  const hub = new DockerFilesWindow({closeOwner:()=>undefined} as never, main, app.getPath('userData'),()=>[server],()=>true,undefined,{info:(message:string,fields?:unknown)=>{console.log(message,JSON.stringify(fields));}});
  const start = performance.now();
  const owner=main.webContents as unknown as SenderLike;
  hub.open(owner,{profileId:'probe',target:{kind:'volume',id:'probe_data',name:'Probe volume'}});
  const win=BrowserWindow.getAllWindows().find(w=>hub.isOwner(w.webContents));
  if(!win||!win.isVisible())throw new Error('Window not immediately visible');
  console.log('NATIVE_VISIBLE_MS='+Math.round(performance.now()-start));
  async function waitTabs(count:number) {
    const deadline=performance.now()+12000;
    while(performance.now()<deadline) {
      try {
        const result=await win!.webContents.executeJavaScript('({count:document.querySelectorAll("[role=tab]").length, secure:typeof window.ivm?.dockerFiles?.subscribe==="function"&&typeof window.ivm?.listConnections==="undefined"&&typeof require==="undefined"})');
        if(result.count===count&&result.secure)return;
      } catch { /* page is navigating */ }
      await delay(30);
    }
    throw new Error('Renderer did not show '+count+' tabs');
  }
  await waitTabs(1);
  console.log('FIRST_TAB_MS='+Math.round(performance.now()-start));
  const second = performance.now();
  hub.open(owner,{profileId:'probe',target:{kind:'image',id:'sha256:'+'a'.repeat(64),name:'Probe image'}});
  await waitTabs(2);
  console.log('SECOND_TAB_MS='+Math.round(performance.now()-second));
  hub.destroy();
  main.destroy();
}
void run().then(()=>{clearTimeout(watchdog);app.exit(0);},error=>{console.error(error);clearTimeout(watchdog);app.exit(1);});
