// During the first flashlight_ps20b draw: the depth texture on unit 7 sampled with comparison off on a 16x16 grid (depth x 255),
// plus its size. Result in window.__st.
(async () => {
  const gl = GLctx; let out = null;
  const vs = '#version 300 es\nin vec2 p; out vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0, 1); }';
  const fs = '#version 300 es\nprecision highp float; uniform highp sampler2D s; in vec2 uv; out vec4 o; void main(){ o = vec4(texture(s, uv).r); }';
  const label = (p) => gl.getAttachedShaders(p).map((s) => (gl.getShaderSource(s).match(/label:\S+ (\S+)/) || [])[1]).join('|');
  const orig = gl.drawElements;
  gl.drawElements = function () {
    const p = gl.getParameter(gl.CURRENT_PROGRAM);
    if (!out && p && /flashlight_ps20b/.test(label(p))) {
      const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE), prevFb = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), vp = gl.getParameter(gl.VIEWPORT);
      gl.activeTexture(gl.TEXTURE7); const t = gl.getParameter(gl.TEXTURE_BINDING_2D); const smp = gl.getParameter(gl.SAMPLER_BINDING);
      out = { tex: !!t, sampler: !!smp };
      if (t) {
        gl.bindSampler(7, null);
        const cmode = gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE), minf = gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER), magf = gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER);
        out.cmode = cmode; out.minf = minf;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        const mk = (ty, s) => { const x = gl.createShader(ty); gl.shaderSource(x, s); gl.compileShader(x); return x; };
        const tp = gl.createProgram(); gl.attachShader(tp, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(tp, mk(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(tp, 0, 'p'); gl.linkProgram(tp);
        gl.activeTexture(gl.TEXTURE14); const tt = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tt); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 16, 16, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tt, 0);
        const st = ['BLEND', 'DEPTH_TEST', 'STENCIL_TEST', 'SCISSOR_TEST', 'CULL_FACE'].map((n) => [n, gl.isEnabled(gl[n])]); st.forEach((x) => gl.disable(gl[x[0]]));
        const cm = gl.getParameter(gl.COLOR_WRITEMASK); gl.colorMask(true, true, true, true);
        gl.useProgram(tp); gl.uniform1i(gl.getUniformLocation(tp, 's'), 7); gl.viewport(0, 0, 16, 16);
        const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING), tv = gl.createVertexArray(); gl.bindVertexArray(tv); const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const px = new Uint8Array(1024); const rf = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rf);
        const rows = []; for (let y = 15; y >= 0; y -= 2) { const r = []; for (let x = 0; x < 16; x += 2) r.push(px[(y * 16 + x) * 4]); rows.push(r.join(' ')); } out.grid = rows;
        gl.bindVertexArray(vao); st.forEach((x) => { if (x[1]) gl.enable(gl[x[0]]); }); gl.colorMask(cm[0], cm[1], cm[2], cm[3]);
        gl.activeTexture(gl.TEXTURE7); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, cmode); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minf); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magf); gl.bindSampler(7, smp);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevFb); gl.viewport(vp[0], vp[1], vp[2], vp[3]); gl.useProgram(p); gl.activeTexture(prevActive);
      }
    }
    return orig.apply(this, arguments);
  };
  await new Promise((r) => setTimeout(r, 1500)); gl.drawElements = orig; window.__st = out; return out ? 'got' : 'none';
})()
