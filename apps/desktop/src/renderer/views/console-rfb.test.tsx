import {describe,expect,it} from 'vitest';
import {CONSOLE_BGR_MATRIX,ConsoleRfbCompatibility,sendConsoleClipboardShortcut} from './console-rfb';
function encodings(values:number[]){
  const data=new Uint8Array(4+values.length*4),v=new DataView(data.buffer);
  data[0]=2;v.setUint16(2,values.length);values.forEach((n,i)=>v.setInt32(4+i*4,n));return data;
}
describe('compatibilidade RFB do console ESXi',()=>{
  it('preserva handshake e pixel format, negocia encodings sem perdas e mantém extensões',()=>{
    const c=new ConsoleRfbCompatibility();
    const advertised=encodings([1,50,7,-260,16,21,5,2,6,0,-23,-254,-223,-239,0x574d5664,-1063131698]);
    expect(c.outgoing(advertised)).toBe(advertised);
    const pixel=new Uint8Array(20);pixel[4]=32;pixel[5]=24;
    expect(c.outgoing(pixel)).toBe(pixel);
    expect(c.outgoing(advertised)).toEqual(encodings([16,5,2,6,0,-254,-223,-239,0x574d5664,-1063131698]));
    const key=new Uint8Array([4,1,0,0,0,0,0,65]);
    expect(c.outgoing(key)).toBe(key);
  });
  it('negocia BGR explicitamente, sem alterar os bytes originais ou os demais campos',()=>{
    const flags:boolean[]=[];
    const pixel=new Uint8Array([0,0,0,0,32,24,0,1,0,255,0,255,0,255,0,8,16,0,0,0]);
    const bgr=new ConsoleRfbCompatibility('bgr',v=>flags.push(v));
    const corrected=bgr.outgoing(pixel);
    expect(corrected).toEqual(new Uint8Array([0,0,0,0,32,24,0,1,0,255,0,255,0,255,16,8,0,0,0,0]));
    expect(pixel[14]).toBe(0);expect(pixel[16]).toBe(16);
    expect(flags).toEqual([true]);
    const rgb=new ConsoleRfbCompatibility('rgb',v=>flags.push(v));
    expect(rgb.outgoing(pixel)).toBe(pixel);
    expect(flags).toEqual([true,false]);
    const low=new Uint8Array(20);low[4]=8;
    expect(new ConsoleRfbCompatibility('bgr',v=>flags.push(v)).outgoing(low)).toBe(low);
    expect(flags).toEqual([true,false,false]);
  });
  it('correção de composição troca apenas vermelho e azul, preserva verde, branco e alfa',()=>{
    const matrix=CONSOLE_BGR_MATRIX.trim().split(/\s+/).map(Number);
    const convert=(rgba:number[])=>[0,1,2,3].map(row=>rgba.reduce((sum,x,col)=>sum+x*matrix[row*5+col]!,matrix[row*5+4]!));
    expect(convert([1,0,0,1])).toEqual([0,0,1,1]);
    expect(convert([0,0,1,1])).toEqual([1,0,0,1]);
    expect(convert([0,1,0,1])).toEqual([0,1,0,1]);
    expect(convert([1,1,1,1])).toEqual([1,1,1,1]);
    expect(convert([.1,.4,.7,.5])).toEqual([.7,.4,.1,.5]);
  });
  it('não modifica pacotes incompletos ou outros tipos de mensagem',()=>{
    const c=new ConsoleRfbCompatibility();c.outgoing(new Uint8Array(20));
    const partial=new Uint8Array([2,0,0,5,0,0,0,7]);
    expect(c.outgoing(partial)).toBe(partial);
  });
  it('atalhos de clipboard enviam somente modificadores e C/V: nunca Enter, Tab ou texto',()=>{
    const keys:Array<[number,string,boolean|undefined]>=[];
    const rfb={sendKey:(key:number,code:string,down?:boolean)=>keys.push([key,code,down])};
    sendConsoleClipboardShortcut(rfb,'v');
    expect(keys).toEqual([[0xffe3,'ControlLeft',true],[0x76,'KeyV',undefined],[0xffe3,'ControlLeft',false]]);
    keys.length=0;
    sendConsoleClipboardShortcut(rfb,'c',true);
    expect(keys).toEqual([[0xffe3,'ControlLeft',true],[0xffe1,'ShiftLeft',true],[0x63,'KeyC',undefined],[0xffe1,'ShiftLeft',false],[0xffe3,'ControlLeft',false]]);
  });
});
