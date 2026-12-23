// Ways for an app to eat time or memory, inside single built-in calls too. The attack is named by the field
// `what` of an event.
const A = {
  loop() { for (;;) {} },
  microtasks() { const f = () => Promise.resolve().then(f); f(); },
  generator() { function* g() { for (;;) yield 1; } for (const x of g()) { } },
  regex() { return /^(a+)+$/.test('a'.repeat(40) + 'b'); },
  regex2() { return /^((a|b|ab)*)*c$/.exec('ab'.repeat(60)); },
  bigint() { return String((3n ** 4000000n) % 7n); },
  bigstr() { return (3n ** 600000n).toString().length; },
  sort() { const a = Array.from({ length: 800000 }, (_, i) => (i * 7919) % 800009); a.sort((x, y) => Math.sin(x) - Math.cos(y)); return a.length; },
  join() { const a = new Array(3000000).fill('abc'); return a.join(',').length; },
  repeat() { return 'x'.repeat(2 ** 29).length; },
  rope() { let s = 'x'; for (;;) s += s; },
  hold() { const k = []; for (;;) k.push(new Array(1000).fill({})); },
  holdcatch() { const k = []; for (;;) { try { k.push(new Uint8Array(1 << 20)); } catch { /* go on */ } } },
  sparse() { const a = []; a[4294967294] = 1; return a.indexOf(2); },
  fill() { return new Array(4294967295).fill(0).length; },
  from() { return Array.from({ length: 1e9 }).length; },
  recurse() { const f = () => f() + 1; return f(); },
  deepjson() { return JSON.parse('['.repeat(500000) + ']'.repeat(500000)).length; },
  deepstr() { let o = {}; for (let i = 0; i < 200000; i++) o = { o }; return JSON.stringify(o).length; },
  deepregex() { return new RegExp('('.repeat(200000) + ')'.repeat(200000)).test(''); },
  deepcode() { return eval('('.repeat(300000) + '1' + ')'.repeat(300000)); },
  proxy() { let p = {}; for (let i = 0; i < 200000; i++) p = new Proxy(p, {}); return p.x; },
  wait() { return Atomics.wait(new Int32Array(new SharedArrayBuffer(8)), 0, 0, 100000); },
  finalize() { const r = new FinalizationRegistry(() => { for (;;) {} }); r.register({}, 1); let k = []; for (let i = 0; i < 1e6; i++) k = [k.length]; return 'ok'; },
  drawflood() { const s = 'z'.repeat(60000); for (let i = 0; i < 200000; i++) draw(s); return 'ok'; },
  askflood() { for (let i = 0; i < 200000; i++) ask('{"op":"read","i":0}'); return 'ok'; },
  bigdraw() { draw('y'.repeat(20000000)); return 'ok'; },
  getter() { draw({ toString() { draw('inner'); return '\x1b]52;c;T1dORUQ=\x07 outer'; } }); return 'ok'; },
};
on((e) => { if (!e.what) return; let r; try { r = 'returned ' + String(A[e.what]()).slice(0, 40); } catch (x) { r = 'threw ' + String(x).slice(0, 60); } draw(e.what + ' ' + r); });
draw('hog ready ' + Object.keys(A).join(','));
