// Captures the GL programs drawn while Module.p2lifted traces a shader (traceShader), with their GLSL sources
(async () => {
  const gl = GLctx, L = Module.p2lifted, seen = new Map();
  const orig = gl.drawElements, origA = gl.drawArrays;
  const rec = () => { if (!L.tracing()) return; const p = gl.getParameter(gl.CURRENT_PROGRAM); if (p) seen.set(p, (seen.get(p) || 0) + 1); };
  gl.drawElements = function () { rec(); return orig.apply(this, arguments); };
  gl.drawArrays = function () { rec(); return origA.apply(this, arguments); };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 1500));
  L.traceShader(null);
  gl.drawElements = orig; gl.drawArrays = origA;
  const out = [];
  for (const [p, n] of seen) out.push({ draws: n, src: gl.getAttachedShaders(p).map((s) => gl.getShaderSource(s)) });
  return JSON.stringify(out);
})()
