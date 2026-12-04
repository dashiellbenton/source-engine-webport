// For each depthwrite draw: the bound draw framebuffer's attachments (color/depth texture or renderbuffer sizes) and viewport. In window.__fbd.
(async () => {
  const gl = GLctx, out = [];
  const label = () => { const p = gl.getParameter(gl.CURRENT_PROGRAM); return p ? gl.getAttachedShaders(p).map((s) => (gl.getShaderSource(s).match(/label:\S+ (\S+)/) || [])[1]).join('|') : ''; };
  const o = gl.drawElements;
  gl.drawElements = function (m, c, t, off) {
    const l = label();
    if (/depthwrite/.test(l) && out.length < 6) {
      const fb = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), att = (a) => fb ? [gl.getFramebufferAttachmentParameter(gl.DRAW_FRAMEBUFFER, a, gl.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE)] : null;
      out.push({ l, count: c, fb: !!fb, color: att(gl.COLOR_ATTACHMENT0), depth: att(gl.DEPTH_ATTACHMENT), ds: att(gl.DEPTH_STENCIL_ATTACHMENT), vp: Array.from(gl.getParameter(gl.VIEWPORT)), depthTest: gl.isEnabled(gl.DEPTH_TEST), depthMask: gl.getParameter(gl.DEPTH_WRITEMASK), cm: gl.getParameter(gl.COLOR_WRITEMASK), status: fb ? gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) : 0 });
    }
    return o.apply(this, arguments);
  };
  await new Promise((r) => setTimeout(r, 1500)); gl.drawElements = o; window.__fbd = out; return out.length;
})()
