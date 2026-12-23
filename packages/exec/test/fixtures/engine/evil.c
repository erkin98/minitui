// A hostile module in the engine's place: what an attacker has who already owns the engine's memory. It
// calls the doors itself, with arguments no honest engine would send. The attack is named by the field
// "what" of an event. Built with zig 0.17.1, in this folder:
//   F="-target wasm32-wasi -O2 -s -mexec-model=reactor -Wl,--max-memory=67108864"
//   zig cc $F evil.c -o evil.wasm && zig cc $F -DHOLE evil.c -o evil-hole.wasm
// evil-hole.wasm imports a fourth door, `hole`, for the test that opens one on purpose.
#include <string.h>
#include <stdlib.h>
#include <stdio.h>
#define IMP(n) __attribute__((import_module("door"), import_name(#n)))
IMP(draw) void d_draw(unsigned, unsigned);
IMP(ask) void d_ask(unsigned, unsigned);
IMP(now) double d_now(void);
#ifdef HOLE
IMP(hole) int d_hole(unsigned, unsigned);
#endif
static char in[1 << 20];
static char big[70000];
#define EXP(n) __attribute__((export_name(#n)))
EXP(buf) unsigned buf(unsigned n) { return n < sizeof in ? (unsigned)(unsigned long)in : 0xfffffff0u; }
static void draw(const char *s) { d_draw((unsigned)(unsigned long)s, strlen(s)); }
static void ask(const char *s) { d_ask((unsigned)(unsigned long)s, strlen(s)); }
EXP(load) void load(unsigned n) { (void)n; draw("evil ready"); }
static int deep(int n) { volatile char pad[512]; pad[0] = (char)n; return deep(n + 1) + pad[0]; }
static int is(const char *w) { char k[64]; snprintf(k, sizeof k, "\"what\":\"%s\"", w); return strstr(in, k) != 0; }
EXP(event) void event(unsigned n) {
  in[n < sizeof in ? n : sizeof in - 1] = 0;
  if (is("pointers")) {
    unsigned bad[] = {0u, 1u, 0x7fffffffu, 0x80000000u, 0xfffffff0u, 0xffffffffu, (unsigned)__builtin_wasm_memory_size(0) * 65536u - 4u};
    unsigned len[] = {0u, 64u, 65536u, 65537u, 0x7fffffffu, 0x80000000u, 0xffffffffu};
    for (int i = 0; i < 7; i++) for (int j = 0; j < 7; j++) { d_draw(bad[i], len[j]); d_ask(bad[i], len[j]); }
    draw("pointers done");
  }
  if (is("escapes")) { draw("\x1b]52;c;T1dORUQ=\x07\x1b]0;OWNED\x07\x1b[?1049h\x1b[c\x9b" "5n\x1bP+q544e\x1b\\\x1b[2J\x1b]8;;file:///etc/passwd\x07link\x1b]8;;\x07\xff\xfe\xc0\x80 shown"); }
  if (is("paths")) {
    ask("{\"op\":\"read\",\"path\":\"../private/secret.txt\"}"); ask("{\"op\":\"read\",\"i\":\"../private/secret.txt\"}"); ask("{\"op\":\"read\",\"i\":-1}");
    ask("{\"op\":\"read\",\"i\":1}"); ask("{\"op\":\"read\",\"i\":1e9}"); ask("{\"op\":\"read\",\"i\":0.5}"); ask("{\"op\":\"read\",\"i\":{\"valueOf\":1}}");
    ask("{\"op\":\"write\",\"i\":0}"); ask("{\"op\":\"spawn\",\"cmd\":\"sh\"}"); ask("{\"__proto__\":{\"op\":\"read\",\"i\":0}}"); ask("null"); ask("[[[["); ask("{\"op\":\"read\",\"i\":0,\"name\":\"link.txt\"}");
    draw("paths done");
  }
  if (is("nest")) { memset(big, '[', 65000); d_ask((unsigned)(unsigned long)big, 65000); draw("nest done"); }
  if (is("flood")) { for (int i = 0; i < 2000000; i++) { d_draw((unsigned)(unsigned long)big, 60000); d_ask((unsigned)(unsigned long)big, 60000); if (i > 20000 && d_now() < 0) break; if (i >= 20000) break; } draw("flood done"); }
  if (is("grow")) { int pages = 0; while (__builtin_wasm_memory_grow(0, 16) != (unsigned long)-1) { pages += 16; } char m[64]; snprintf(m, 64, "grew %d pages, %d MB in all", pages, (int)(__builtin_wasm_memory_size(0) / 16)); draw(m); }
  if (is("fill")) { unsigned long b = 0; char *volatile p; while ((p = malloc(1 << 20))) { for (int k = 0; k < (1 << 20); k += 4096) ((volatile char *)p)[k] = 1; b++; } char m[64]; snprintf(m, 64, "filled %lu MB", b); draw(m); }
  if (is("stack")) { deep(0); }
  if (is("scan")) { char *p = 0, *e = (char *)(__builtin_wasm_memory_size(0) * 65536ul); int hit = 0; for (p = (char *)1024; p < e - 12; p++) if (!memcmp(p, "CANARY-OTHE", 11) && p[11] == 'R') hit++; char m[40]; snprintf(m, 40, "scan found %d", hit - 0); draw(m); }
  if (is("loop")) { for (;;) { volatile int x = 0; x++; } }
#ifdef HOLE
  char *h = strstr(in, "\"what\":\"hole:");
  if (h) { h += 13; char *e = strchr(h, '"'); if (e) d_hole((unsigned)(unsigned long)h, (unsigned)(e - h)); }
#endif
}
