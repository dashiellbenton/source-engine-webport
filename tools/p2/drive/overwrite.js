// Boosts the traced shader to bright magenta, then reads the doorway centre right after its draw, after each later draw (first change
// reported), and at the present blit, to see whether something covers it
(async () => {
  const gl = GLctx, L = Module.p2lifted; const X = 640, Y = 565, px = new Uint8Array(4);
  const read = () => { const r = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)); gl.readPixels(X, Y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, r); return Array.from(px).join(','); };
  let watching = false, after = null, changes = [], atBlit = null, n = 0;
  const orig = gl.drawElements, origA = gl.drawArrays, origB = gl.blitFramebuffer, origC = gl.clear;
  const post = (what) => { if (!watching || changes.length > 6) return; const v = read(); if (v !== after) { changes.push([n, what, gl.getParameter(gl.CURRENT_PROGRAM) && gl.getAttachedShaders(gl.getParameter(gl.CURRENT_PROGRAM)).map((s) => (gl.getShaderSource(s).match(/label:(\S+ \S+)/) || [])[1]).join('|'), v]); after = v; } };
  gl.drawElements = function () {
    n++;
    const t = L.tracing() && !watching;
    if (t) { const p = gl.getParameter(gl.CURRENT_PROGRAM), l = gl.getUniformLocation(p, 'pc[8]'); gl.uniform4f(l, 50, 0, 50, 0); }
    const r = orig.apply(this, arguments);
    if (t) { watching = true; after = read(); changes.push([n, 'fizzler', '', after]); } else post('draw');
    return r;
  };
  gl.drawArrays = function () { n++; const r = origA.apply(this, arguments); post('arrays'); return r; };
  gl.clear = function () { const r = origC.apply(this, arguments); post('clear'); return r; };
  gl.blitFramebuffer = function () { if (watching && !atBlit) { const r = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.readPixels(X, Y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); atBlit = Array.from(px).join(','); } return origB.apply(this, arguments); };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 1000));
  L.traceShader(null); gl.drawElements = orig; gl.drawArrays = origA; gl.blitFramebuffer = origB; gl.clear = origC;
  return JSON.stringify({ changes, atBlit });
})()
