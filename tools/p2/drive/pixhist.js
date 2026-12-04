// Pixel history over a few frames: window.__px = [x, y] in canvas pixels from the top left (offscreen targets are top-down, the default
// framebuffer bottom-up). After each draw, reads that pixel of the bound
// draw framebuffer and records the draws that changed it (draw number, shader labels, framebuffer, RGBA). Result in window.__pixhist.
(async () => {
  const gl = GLctx, [X, Y] = window.__px, px = new Uint8Array(4), out = [];
  const read = () => { const r = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), d = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, d); gl.readPixels(X, d ? Y : gl.drawingBufferHeight - 1 - Y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, r); return Array.from(px).join(','); };
  const fbs = new Map(), fbId = (f) => { if (!f) return 'default'; if (!fbs.has(f)) fbs.set(f, 'fb' + fbs.size); return fbs.get(f); };
  const label = () => { const p = gl.getParameter(gl.CURRENT_PROGRAM); return p ? gl.getAttachedShaders(p).map((s) => (gl.getShaderSource(s).match(/label:(\S+ \S+)/) || [])[1]).join('|') : ''; };
  let n = 0, last = {}, on = false;
  const wrap = (name) => { const o = gl[name]; gl[name] = function () { const r = o.apply(this, arguments); if (on) { n++; const f = fbId(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)), v = read(); if (last[f] !== v && out.length < 80) { out.push([n, name, f + (name === 'blitFramebuffer' ? '<' + fbId(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)) + ' ' + Array.from(arguments).slice(0, 8).join(' ') : ''), label(), v]); last[f] = v; } } return r; }; return o; };
  const oE = wrap('drawElements'), oA = wrap('drawArrays'), oR = wrap('drawRangeElements'), oC = wrap('clear'), oB = wrap('blitFramebuffer');
  await new Promise((r) => requestAnimationFrame(r)); on = true;
  for (let k = 0; k < 3; k++) await new Promise((r) => requestAnimationFrame(r)); on = false;
  gl.drawElements = oE; gl.drawArrays = oA; gl.drawRangeElements = oR; gl.clear = oC; gl.blitFramebuffer = oB;
  window.__pixhist = out; return out.length;
})()
