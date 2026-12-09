// Loads the pattern generator (lgwasm.wasm, built from Sources/lgwasm) and
// exposes one call:
//
//   const lg = await loadGenerator(new URL("lgwasm.wasm", import.meta.url));
//   const pattern = lg.generate({ symmetry: "p4m", persistence: 40, ncurves: 3 });
//
// `pattern` is the WebPattern JSON the background renderer already draws.
// The module is a WASI reactor; the handful of system calls it makes are
// answered here, so nothing else needs loading.  Works in a page, a worker
// and Node.  generate() is synchronous and can take a while: call it from a
// worker so a slow or stuck run can be terminated.

const ESUCCESS = 0, EBADF = 8, ENOSYS = 52;

function wasi(getMemory, log) {
  const view = () => new DataView(getMemory().buffer);
  const bytes = () => new Uint8Array(getMemory().buffer);
  const decoder = new TextDecoder();
  const pending = { 1: "", 2: "" };
  const known = {
    args_sizes_get(argc, size) { view().setUint32(argc, 0, true); view().setUint32(size, 0, true); return ESUCCESS; },
    args_get() { return ESUCCESS; },
    environ_sizes_get(count, size) { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return ESUCCESS; },
    environ_get() { return ESUCCESS; },
    clock_time_get(id, precision, out) {
      const ms = id === 0 ? Date.now() : performance.now();
      view().setBigUint64(out, BigInt(Math.round(ms * 1e6)), true);
      return ESUCCESS;
    },
    clock_res_get(id, out) { view().setBigUint64(out, 1000n, true); return ESUCCESS; },
    random_get(pointer, length) {
      // getRandomValues fills at most 65536 bytes a call, and not a shared buffer.
      for (let done = 0; done < length; done += 65536) {
        const chunk = new Uint8Array(Math.min(65536, length - done));
        crypto.getRandomValues(chunk);
        bytes().set(chunk, pointer + done);
      }
      return ESUCCESS;
    },
    fd_write(fd, iovs, count, written) {
      let total = 0;
      for (let i = 0; i < count; i++) {
        const at = view().getUint32(iovs + 8 * i, true), n = view().getUint32(iovs + 8 * i + 4, true);
        if (fd === 1 || fd === 2) pending[fd] += decoder.decode(bytes().slice(at, at + n), { stream: true });
        total += n;
      }
      for (const stream of [1, 2]) {
        const lines = pending[stream].split("\n");
        pending[stream] = lines.pop();
        for (const line of lines) log(line, stream);
      }
      view().setUint32(written, total, true);
      return ESUCCESS;
    },
    fd_fdstat_get(fd, out) {
      if (fd > 2) return EBADF;
      bytes().fill(0, out, out + 24);
      view().setUint8(out, 2);            // a character device
      return ESUCCESS;
    },
    fd_prestat_get() { return EBADF; },   // no preopened directories
    fd_close() { return ESUCCESS; },
    proc_exit(code) { throw new Error(`generator exited (${code})`); },
    sched_yield() { return ESUCCESS; },
  };
  // Anything else (files, sockets, polling) reports "not supported".
  return new Proxy(known, { get: (target, name) => target[name] ?? (() => ENOSYS) });
}

export async function loadGenerator(source, { log = () => {} } = {}) {
  let memory;
  const imports = { wasi_snapshot_preview1: wasi(() => memory, log) };
  const module = source instanceof WebAssembly.Module ? source
    : source instanceof ArrayBuffer || ArrayBuffer.isView(source) ? await WebAssembly.compile(source)
    : await WebAssembly.compileStreaming(fetch(source));
  // Give every import the module asks for an answer, whatever namespace it is in.
  for (const { module: space, name, kind } of WebAssembly.Module.imports(module)) {
    if (space === "wasi_snapshot_preview1") continue;
    if (kind !== "function") throw new Error(`unexpected import ${space}.${name}`);
    (imports[space] ??= {})[name] = () => { throw new Error(`${space}.${name} is not available`); };
  }
  const { exports } = await WebAssembly.instantiate(module, imports);
  memory = exports.memory;
  exports._initialize?.();

  const encoder = new TextEncoder(), decoder = new TextDecoder();
  return {
    /** Returns a WebPattern; throws if the generator fails or traps. */
    generate(request) {
      const input = encoder.encode(JSON.stringify(request));
      const pointer = exports.lg_alloc(input.length);
      new Uint8Array(memory.buffer, pointer, input.length).set(input);
      const status = exports.lg_generate(pointer, input.length);
      exports.lg_free(pointer);
      const at = exports.lg_result_ptr(), length = exports.lg_result_len();
      const reply = JSON.parse(decoder.decode(new Uint8Array(memory.buffer, at, length).slice()));
      if (status !== 0) throw new Error(reply.error ?? "generation failed");
      return reply;
    },
  };
}
