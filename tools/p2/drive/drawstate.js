// GL state at the traced shader's first draws (globalThis.__progName, default solidenergy)
(async () => {
  const gl = GLctx, L = Module.p2lifted, out = [];
  const orig = gl.drawElements;
  gl.drawElements = function (mode, count, type, off) {
    if (L.tracing() && out.length < 2) {
      const p = gl.getParameter(gl.CURRENT_PROGRAM), u = (n) => { const l = gl.getUniformLocation(p, n); return l ? gl.getUniform(p, l) : 'none'; };
      out.push({ count, alpha_ref: u('alpha_ref'), srgb: u('flSRGBWrite'), blend: gl.isEnabled(gl.BLEND), bf: [gl.getParameter(gl.BLEND_SRC_RGB), gl.getParameter(gl.BLEND_DST_RGB), gl.getParameter(gl.BLEND_SRC_ALPHA), gl.getParameter(gl.BLEND_DST_ALPHA)], beq: gl.getParameter(gl.BLEND_EQUATION_RGB),
        depth: gl.isEnabled(gl.DEPTH_TEST), dfunc: gl.getParameter(gl.DEPTH_FUNC), dmask: gl.getParameter(gl.DEPTH_WRITEMASK), stencil: gl.isEnabled(gl.STENCIL_TEST), sfunc: gl.getParameter(gl.STENCIL_FUNC), cmask: gl.getParameter(gl.COLOR_WRITEMASK),
        cull: gl.isEnabled(gl.CULL_FACE), cullFace: gl.getParameter(gl.CULL_FACE_MODE), scissor: gl.isEnabled(gl.SCISSOR_TEST), sbox: Array.from(gl.getParameter(gl.SCISSOR_BOX)), vp: Array.from(gl.getParameter(gl.VIEWPORT)), fb: !!gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), drawbuf: gl.getParameter(gl.DRAW_BUFFER0), err: gl.getError() });
    }
    return orig.apply(this, arguments);
  };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 1000));
  L.traceShader(null); gl.drawElements = orig;
  return JSON.stringify(out);
})()
