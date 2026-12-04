// Frames per second over 4 seconds (requestAnimationFrame callbacks that saw a GL present in between)
(async () => {
  const gl = GLctx, o = gl.blitFramebuffer; let n = 0;
  gl.blitFramebuffer = function () { if (gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === null) n++; return o.apply(this, arguments); };
  await new Promise((r) => setTimeout(r, 4000)); gl.blitFramebuffer = o; return (n / 4).toFixed(1);
})()
