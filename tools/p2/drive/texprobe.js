// During the traced shader's first draw: for texture units 0-7, read a 16x16 corner of each bound 2D texture (mean RGBA)
(async () => {
  const gl = GLctx, L = Module.p2lifted; let out = null;
  const orig = gl.drawElements;
  gl.drawElements = function () {
    if (L.tracing() && !out) {
      out = {};
      const active = gl.getParameter(gl.ACTIVE_TEXTURE), fbPrev = gl.getParameter(gl.FRAMEBUFFER_BINDING), rfb = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      const fb = gl.createFramebuffer();
      for (let u = 0; u < 8; u++) {
        gl.activeTexture(gl.TEXTURE0 + u);
        const t = gl.getParameter(gl.TEXTURE_BINDING_2D);
        if (!t) { out[u] = null; continue; }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        const st = gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER);
        if (st !== gl.FRAMEBUFFER_COMPLETE) { out[u] = 'fbstatus ' + st; continue; }
        const px = new Uint8Array(16 * 16 * 4); gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const m = [0, 0, 0, 0]; for (let i = 0; i < px.length; i++) m[i & 3] += px[i]; out[u] = { name: t.name, mean: m.map((v) => (v / 256).toFixed(1)), err: gl.getError() };
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rfb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbPrev); gl.deleteFramebuffer(fb); gl.activeTexture(active);
    }
    return orig.apply(this, arguments);
  };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 1000));
  L.traceShader(null); gl.drawElements = orig;
  return JSON.stringify(out);
})()
