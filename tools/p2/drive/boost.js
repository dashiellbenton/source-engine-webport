// For ~2 s, every traced-shader draw first gets pc[8] (flow colour) set to bright white, to see where its fragments land
(async () => {
  const gl = GLctx, L = Module.p2lifted; let n = 0;
  const orig = gl.drawElements;
  gl.drawElements = function () {
    if (L.tracing()) { const p = gl.getParameter(gl.CURRENT_PROGRAM); const l = gl.getUniformLocation(p, 'pc[8]'); if (l) { gl.uniform4f(l, 50, 0, 50, 0); n++; } if (globalThis.__noDepth) { gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); } }
    return orig.apply(this, arguments);
  };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 2500));
  globalThis.__boostRestore = () => { L.traceShader(null); gl.drawElements = orig; };
  return n;
})()
