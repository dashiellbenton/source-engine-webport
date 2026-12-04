// Which framebuffers the draws go to over ~1 s, and which one the traced shader's draws use
(async () => {
  const gl = GLctx, L = Module.p2lifted, all = new Map(), mine = new Map(); const ids = new Map(); let next = 1;
  const id = (f) => { if (!f) return 'default'; if (!ids.has(f)) ids.set(f, next++); const a = gl.getFramebufferAttachmentParameter; return 'fb' + ids.get(f); };
  const orig = gl.drawElements, origB = gl.blitFramebuffer, blits = [];
  gl.drawElements = function () { const k = id(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)); all.set(k, (all.get(k) || 0) + 1); if (L.tracing()) mine.set(k, (mine.get(k) || 0) + 1); return orig.apply(this, arguments); };
  gl.blitFramebuffer = function () { if (blits.length < 20) blits.push(id(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)) + '->' + id(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)) + ' ' + Array.from(arguments).slice(0, 8).join(',')); return origB.apply(this, arguments); };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 1000));
  L.traceShader(null); gl.drawElements = orig; gl.blitFramebuffer = origB;
  return JSON.stringify({ all: [...all], mine: [...mine], blits: [...new Set(blits)] });
})()
