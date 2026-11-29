import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
test('self-contained module registers once, fits inline delivery and exposes no hardware service path',async()=>{
 const code=await readFile(new URL('../../frontend/dist/dynamic-energy-dashboard.js',import.meta.url),'utf8');
 assert.ok(Buffer.byteLength(code)<125000);assert.ok(!/^\s*import\s/m.test(code));
 assert.ok(!/call_service|switch\.turn_|mqtt\.publish/.test(code));
 const tags=new Map(),window={};const context=vm.createContext({HTMLElement:class{},customElements:{get:n=>tags.get(n),define:(n,c)=>{assert.ok(!tags.has(n));tags.set(n,c);}},window});
 vm.runInContext(code,context);vm.runInContext(code,context);
 assert.equal(tags.size,1);assert.equal(window.customCards.length,1);assert.equal(typeof tags.get('dynamic-energy-dashboard'),'function');
});
