// Reads pc[] uniforms of the programs drawn while a shader is traced (globalThis.__progName, default solidenergy)
(async () => {
  const gl = GLctx, L = Module.p2lifted, out = [];
  const orig = gl.drawElements;
  gl.drawElements = function () {
    if (L.tracing() && out.length < 3) { const p = gl.getParameter(gl.CURRENT_PROGRAM); const r = {}; for (const i of [3, 6, 7, 8, 30]) { const l = gl.getUniformLocation(p, 'pc[' + i + ']'); r[i] = l ? Array.from(gl.getUniform(p, l)) : null; } out.push(r); }
    return orig.apply(this, arguments);
  };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 1000));
  L.traceShader(null); gl.drawElements = orig;
  return JSON.stringify(out);
})()
