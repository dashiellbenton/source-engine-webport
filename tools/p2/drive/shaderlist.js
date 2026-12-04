// Counts draws per shader-program label over two frames; result in window.__shaders
(async () => {
  const gl = GLctx, out = {};
  const label = () => { const p = gl.getParameter(gl.CURRENT_PROGRAM); return p ? gl.getAttachedShaders(p).map((s) => (gl.getShaderSource(s).match(/label:\S+ (\S+)/) || [])[1]).join('|') : ''; };
  const o = gl.drawElements, oA = gl.drawArrays; let on = false;
  gl.drawElements = function () { if (on) { const l = label() + (gl.isEnabled(gl.BLEND) ? ' blend' + gl.getParameter(gl.BLEND_SRC_RGB) + ',' + gl.getParameter(gl.BLEND_DST_RGB) : ''); out[l] = (out[l] || 0) + 1; } return o.apply(this, arguments); };
  gl.drawArrays = function () { if (on) { const l = label() + (gl.isEnabled(gl.BLEND) ? ' blend' + gl.getParameter(gl.BLEND_SRC_RGB) + ',' + gl.getParameter(gl.BLEND_DST_RGB) : ''); out[l] = (out[l] || 0) + 1; } return oA.apply(this, arguments); };
  await new Promise((r) => requestAnimationFrame(r)); on = true;
  for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
  on = false; gl.drawElements = o; gl.drawArrays = oA; window.__shaders = out; return Object.keys(out).length;
})()
