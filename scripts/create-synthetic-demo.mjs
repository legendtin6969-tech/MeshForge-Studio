import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildSyntheticTestGlb } from '../packages/core/src/glb-utils.mjs';
const out = fileURLToPath(new URL('../apps/web/public/samples/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
function crc32(buf) {
  let n = 0xffffffff;
  for (const b of buf) {
    n ^= b;
    for (let k=0;k<8;k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  }
  return (n ^ 0xffffffff) >>> 0;
}
function part(type, body) {
  const tag=Buffer.from(type), size=Buffer.alloc(4), sum=Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  sum.writeUInt32BE(crc32(Buffer.concat([tag,body])));
  return Buffer.concat([size,tag,body,sum]);
}
function png(rgb) {
  const n=256, ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(n,0); ihdr.writeUInt32BE(n,4); ihdr[8]=8; ihdr[9]=2;
  const stride=1+n*3, raw=Buffer.alloc(n*stride);
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) {
    const dx=(x-128)/75, dy=(y-128)/98;
    const inside=Math.abs(dx)+Math.abs(dy)<1;
    const shade=inside ? (dx>0 ? .75 : 1.0)*(dy>0 ? .75:1.0) : .18;
    raw.set((inside?rgb:[35,44,61]).map(c=>inside?Math.round(c*shade):c), y*stride+1+x*3);
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),part('IHDR',ihdr),part('IDAT',zlib.deflateSync(raw)),part('IEND',Buffer.alloc(0))]);
}
fs.writeFileSync(path.join(out,'demo-a.png'),png([52,211,173]));
fs.writeFileSync(path.join(out,'demo-b.png'),png([196,141,255]));
fs.writeFileSync(path.join(out,'demo-pbr.glb'),buildSyntheticTestGlb({textured:true}));
fs.writeFileSync(path.join(out,'demo-clay.glb'),buildSyntheticTestGlb({textured:false}));
console.log('Wrote synthetic demo fixtures (no model inference).');
