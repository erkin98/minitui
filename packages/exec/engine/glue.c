// The closed engine: quickjs-ng with three doors to the host (draw, ask, now) and nothing else.
//
// The module imports those three functions and exports buf, load and event. The host writes bytes
// at the address buf returns, then calls load (the app's source, once) or event (one JSON event).
// build.sh compiles this file; the committed engine.wasm must match it byte for byte.
#include <stdlib.h>
#include <string.h>

#include "vendor/quickjs.h"

#define IMP(n) __attribute__((import_module("door"), import_name(#n)))
#define EXP(n) __attribute__((export_name(#n)))
#define P(x) ((unsigned)(unsigned long)(x))

IMP(draw) void d_draw(unsigned, unsigned);
IMP(ask) void d_ask(unsigned, unsigned);
IMP(now) double d_now(void);

static JSRuntime *rt;
static JSContext *cx;
static JSValue handler;
static char *in;
static unsigned cap;

// What the C library would ask an operating system for is answered here, inside the module, so the
// module needs no import for it. Files answer 8 (bad descriptor), the environment is empty, the
// clock is the now door, and leaving the process is a trap.
int __imported_wasi_snapshot_preview1_clock_time_get(int id, long long prec, int out) {
  (void)id;
  (void)prec;
  *(unsigned long long *)(unsigned long)(unsigned)out = (unsigned long long)(d_now() * 1e6);
  return 0;
}
int __imported_wasi_snapshot_preview1_fd_write(int a, int b, int c, int d) {
  (void)a;
  (void)b;
  (void)c;
  (void)d;
  return 8;
}
int __imported_wasi_snapshot_preview1_fd_read(int a, int b, int c, int d) {
  (void)a;
  (void)b;
  (void)c;
  (void)d;
  return 8;
}
int __imported_wasi_snapshot_preview1_fd_close(int a) {
  (void)a;
  return 8;
}
int close(int a) {
  (void)a;
  return -1;
}
int __imported_wasi_snapshot_preview1_fd_seek(int a, long long b, int c, int d) {
  (void)a;
  (void)b;
  (void)c;
  (void)d;
  return 8;
}
int __imported_wasi_snapshot_preview1_fd_fdstat_get(int a, int b) {
  (void)a;
  (void)b;
  return 8;
}
int __imported_wasi_snapshot_preview1_fd_prestat_get(int a, int b) {
  (void)a;
  (void)b;
  return 8;
}
int __imported_wasi_snapshot_preview1_fd_prestat_dir_name(int a, int b, int c) {
  (void)a;
  (void)b;
  (void)c;
  return 8;
}
int __imported_wasi_snapshot_preview1_environ_get(int a, int b) {
  (void)a;
  (void)b;
  return 0;
}
int __imported_wasi_snapshot_preview1_environ_sizes_get(int a, int b) {
  *(int *)(unsigned long)(unsigned)a = 0;
  *(int *)(unsigned long)(unsigned)b = 0;
  return 0;
}
int __imported_wasi_snapshot_preview1_random_get(int a, int n) {
  for (int i = 0; i < n; i++) ((char *)(unsigned long)(unsigned)a)[i] = (char)rand();
  return 0;
}
int __imported_wasi_snapshot_preview1_sched_yield(void) { return 0; }
_Noreturn void __imported_wasi_snapshot_preview1_proc_exit(int c) {
  (void)c;
  __builtin_trap();
}

// The four functions an app has: draw(text), ask(text), now() and on(handler).
static JSValue j_text(JSContext *c, JSValueConst v, void (*f)(unsigned, unsigned)) {
  size_t n;
  const char *s = JS_ToCStringLen(c, &n, v);
  if (!s) return JS_EXCEPTION;
  f(P(s), (unsigned)n);
  JS_FreeCString(c, s);
  return JS_UNDEFINED;
}
static JSValue j_draw(JSContext *c, JSValueConst t, int n, JSValueConst *a) {
  (void)t;
  return n < 1 ? JS_UNDEFINED : j_text(c, a[0], d_draw);
}
static JSValue j_ask(JSContext *c, JSValueConst t, int n, JSValueConst *a) {
  (void)t;
  return n < 1 ? JS_UNDEFINED : j_text(c, a[0], d_ask);
}
static JSValue j_now(JSContext *c, JSValueConst t, int n, JSValueConst *a) {
  (void)t;
  (void)n;
  (void)a;
  return JS_NewFloat64(c, d_now());
}
static JSValue j_on(JSContext *c, JSValueConst t, int n, JSValueConst *a) {
  (void)t;
  if (n < 1 || !JS_IsFunction(c, a[0])) return JS_UNDEFINED;
  JS_FreeValue(c, handler);
  handler = JS_DupValue(c, a[0]);
  return JS_UNDEFINED;
}

// An error thrown by the app's own code becomes a frame, so the person sees why the screen stopped. Three
// kinds show nothing: a rejected promise that nobody handles, an error thrown in a queued job, and a thrown
// value that cannot be turned into text.
static void problem(JSValue e, char to[300]) {
  const char *s = JS_ToCString(cx, e);
  if (s) {
    strcpy(to, "app error: ");
    strncat(to, s, 280);
    JS_FreeCString(cx, s);
  } else {
    JS_FreeValue(cx, JS_GetException(cx));
  }
  JS_FreeValue(cx, e);
}
static void jobs(void) {
  JSContext *c;
  while (JS_ExecutePendingJob(rt, &c) != 0) {
  }
}

// The end of a turn. The error of the turn becomes text at once, what waits runs, and then the error is
// drawn, because the last frame is the one minitui gets.
static void finish(JSValue v) {
  char error[300] = "";
  if (JS_IsException(v)) problem(JS_GetException(cx), error);
  JS_FreeValue(cx, v);
  jobs();
  if (error[0]) d_draw(P(error), (unsigned)strlen(error));
}

EXP(buf) unsigned buf(unsigned n) {
  if (n > (16u << 20)) return 0xfffffff0u;
  if (n + 1 > cap) {
    free(in);
    in = malloc(n + 1);
    cap = in ? n + 1 : 0;
  }
  return in ? P(in) : 0xfffffff0u;
}

EXP(load) void load(unsigned n) {
  if (n >= cap) return;
  in[n] = 0;
  rt = JS_NewRuntime();
  JS_SetMemoryLimit(rt, 40u << 20);
  JS_SetMaxStackSize(rt, 256 * 1024);
  cx = JS_NewContext(rt);
  handler = JS_UNDEFINED;
  JSValue g = JS_GetGlobalObject(cx);
  JS_SetPropertyStr(cx, g, "draw", JS_NewCFunction(cx, j_draw, "draw", 1));
  JS_SetPropertyStr(cx, g, "ask", JS_NewCFunction(cx, j_ask, "ask", 1));
  JS_SetPropertyStr(cx, g, "now", JS_NewCFunction(cx, j_now, "now", 0));
  JS_SetPropertyStr(cx, g, "on", JS_NewCFunction(cx, j_on, "on", 1));
  JS_FreeValue(cx, g);
  JSValue v = JS_Eval(cx, in, n, "app.js", JS_EVAL_TYPE_GLOBAL);
  finish(v);
}

EXP(event) void event(unsigned n) {
  if (n >= cap || !cx) return;
  in[n] = 0;
  JSValue e = JS_ParseJSON(cx, in, n, "event");
  if (JS_IsException(e)) {
    finish(e);
    return;
  }
  JSValue v = JS_UNDEFINED;
  if (JS_IsFunction(cx, handler)) {
    JSValue a[1] = {e};
    JSValue f = JS_DupValue(cx, handler);
    v = JS_Call(cx, f, JS_UNDEFINED, 1, (JSValueConst *)a);
    JS_FreeValue(cx, f);
  }
  JS_FreeValue(cx, e);
  finish(v);
}
