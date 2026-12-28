/** noVNC 1.7 flushes SetPixelFormat and SetEncodings as separate RFB messages.
 * Keep standard pixel negotiation and remove lossy video/JPEG and CopyRect
 * (which can leave stale regions on older ESXi consoles). Preserve pseudo
 * encodings for resizing, cursors, keyboard and clipboard.
 */
export class ConsoleRfbCompatibility {
  private initialized=false;
  outgoing(data:Uint8Array):Uint8Array {
    if(!this.initialized){
      if(data.length===20&&data[0]===0&&data[1]===0&&data[2]===0&&data[3]===0)this.initialized=true;
      return data;
    }
    if(data.length<4||data[0]!==2||data[1]!==0)return data;
    const v=new DataView(data.buffer,data.byteOffset,data.byteLength);
    const count=v.getUint16(2);
    if(data.length!==4+count*4)return data;
    // Confirm this is a noVNC SetEncodings advertisement, not arbitrary payload bytes.
    const advertised=Array.from({length:count},(_,i)=>v.getInt32(4+i*4));
    if(!advertised.includes(0)||!advertised.includes(-223))return data;
    const encodings:number[]=[];
    for(const n of advertised){
      if(n===1||n===7||n===21||n===50||n===-260||(n>=-32&&n<=-23))continue;
      encodings.push(n);
    }
    const out=new Uint8Array(4+4*encodings.length),view=new DataView(out.buffer);
    out[0]=2;view.setUint16(2,encodings.length);
    encodings.forEach((n,i)=>view.setInt32(4+i*4,n));
    return out;
  }
}

/** RFB KeyEvent takes X11 keysyms, not DOM keycodes. No clipboard contents are logged. */
export function consoleTextKeys(text:string):number[] {
  const keys:number[]=[];
  for(const char of text.replace(/\r\n?/g,'\n')){
    const n=char.codePointAt(0)!;
    if(n===10)keys.push(0xff0d);
    else if(n===9)keys.push(0xff09);
    else if(n>=32&&n!==127&&!(n>=128&&n<160))keys.push(n<=255?n:0x01000000|n);
    else throw new Error('A área de transferência contém caracteres de controle não suportados.');
    if(keys.length>8192)throw new Error('O texto é muito longo para colagem por teclado (limite de 8192 caracteres). Use a sincronização da área de transferência.');
  }
  return keys;
}
