// Redraws the traced shader's first draw with a debug copy of its program: the fragment shader's output replaced by
// globalThis.__dbgExpr (GLSL vec4, may use the shader's temporaries), all uniforms copied, blending off. Reads back where it landed.
(async () => {
  const gl = GLctx, L = Module.p2lifted; let out = null;
  const expr = globalThis.__dbgExpr || 'vec4(1.0, 0.0, 1.0, 1.0)';
  const orig = gl.drawElements;
  gl.drawElements = function (mode, count, type, off) {
    const r = orig.apply(this, arguments);
    if (L.tracing() && !out) {
      const p = gl.getParameter(gl.CURRENT_PROGRAM), [vsh, fsh] = gl.getAttachedShaders(p).sort((a, b) => gl.getShaderParameter(a, gl.SHADER_TYPE) === gl.VERTEX_SHADER ? -1 : 1);
      let fsrc = gl.getShaderSource(fsh).replace(/\tvec3 sRGBFragData;[\s\S]*?\n}\s*$/, '\tgl_FragData[0] = ' + expr + ';\n}\n');
      const mk = (t, s) => { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h)); return h; };
      const q = gl.createProgram(); gl.attachShader(q, vsh); gl.attachShader(q, mk(gl.FRAGMENT_SHADER, fsrc));
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i++) { const a = gl.getActiveAttrib(p, i); gl.bindAttribLocation(q, gl.getAttribLocation(p, a.name), a.name); }
      gl.linkProgram(q); if (!gl.getProgramParameter(q, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(q));
      gl.useProgram(q);
      const set = (name, type, v) => { const l = gl.getUniformLocation(q, name); if (!l) return; if (type === gl.FLOAT_VEC4) gl.uniform4fv(l, v); else if (type === gl.FLOAT) gl.uniform1f(l, v); else if (type === gl.SAMPLER_2D || type === gl.SAMPLER_3D || type === gl.SAMPLER_CUBE || type === gl.INT) gl.uniform1i(l, v); };
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
        const u = gl.getActiveUniform(p, i), base = u.name.replace(/\[0\]$/, '');
        for (let k = 0; k < u.size; k++) { const n = u.size > 1 ? base + '[' + k + ']' : u.name; set(n, u.type, gl.getUniform(p, gl.getUniformLocation(p, n))); }
      }
      const blend = gl.isEnabled(gl.BLEND), mask = gl.getParameter(gl.COLOR_WRITEMASK);
      gl.disable(gl.BLEND); gl.colorMask(true, true, true, true); const dt = gl.isEnabled(gl.DEPTH_TEST), st = gl.isEnabled(gl.STENCIL_TEST); out = { depthFunc: gl.getParameter(gl.DEPTH_FUNC), stencil: st, stencilFunc: gl.getParameter(gl.STENCIL_FUNC), stencilRef: gl.getParameter(gl.STENCIL_REF), cull: gl.isEnabled(gl.CULL_FACE) }; gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
      orig.call(gl, mode, count, type, off);
      if (blend) gl.enable(gl.BLEND); gl.colorMask(...mask); if (dt) gl.enable(gl.DEPTH_TEST); if (st) gl.enable(gl.STENCIL_TEST); const pre = out;
      gl.useProgram(p);
      // Read the whole target and report the bounding box and mean of pixels close to the debug colour's channels
      const vp = gl.getParameter(gl.VIEWPORT), w = vp[2], h = vp[3], px = new Uint8Array(w * h * 4);
      const rfb = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING));
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rfb);
      out = { count, err: gl.getError(), samples: [], w, h, pre };
      let n = 0, x0 = w, y0 = h, x1 = -1, y1 = -1; const m = [0, 0, 0, 0];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (px[i] > 200 && px[i + 2] > 200 && px[i + 1] < 60) { n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } }
      out.magenta = { n, box: [x0, y0, x1, y1] };
      if (globalThis.__dbgBox) { const [a, b, c, d] = globalThis.__dbgBox, mm = [0, 0, 0, 0]; let k = 0; for (let y = b; y <= d; y += 4) for (let x = a; x <= c; x += 4) { const i = (y * w + x) * 4; for (let j = 0; j < 4; j++) mm[j] += px[i + j]; k++; } out.boxMean = mm.map((v) => +(v / k).toFixed(1)); }
      for (const [fx, fy] of [[0.5, 0.5], [0.5, 0.3], [0.5, 0.15], [0.4, 0.4], [0.6, 0.4]]) { const x = Math.floor(fx * w), y = Math.floor(fy * h), i = (y * w + x) * 4; out.samples.push([fx, fy, px[i], px[i + 1], px[i + 2], px[i + 3]]); }
    }
    return r;
  };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 1000));
  L.traceShader(null); gl.drawElements = orig;
  return JSON.stringify(out);
})()
