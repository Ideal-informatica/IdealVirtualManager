import {describe,expect,it} from 'vitest';
import {ConsoleRfbCompatibility,consoleTextKeys} from './console-rfb';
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
  it('não modifica pacotes incompletos ou outros tipos de mensagem',()=>{
    const c=new ConsoleRfbCompatibility();c.outgoing(new Uint8Array(20));
    const partial=new Uint8Array([2,0,0,5,0,0,0,7]);
    expect(c.outgoing(partial)).toBe(partial);
  });
  it('converte texto e CRLF em keysyms, conservando Unicode e teclas especiais',()=>{
    expect(consoleTextKeys('Aé\r\n\t中')).toEqual([65,233,0xff0d,0xff09,0x01004e2d]);
    expect(()=>consoleTextKeys('a\x1b')).toThrow(/controle/);
    expect(()=>consoleTextKeys('a'.repeat(8193))).toThrow(/8192/);
  });
});
