// During the first shadow_ps20b draw: unit 0's texture (the render-to-texture shadow atlas) drawn at 256x256; returns the alpha channel
// as a base64 PNG data URL in window.__rtt
(async () => {
  const gl = GLctx; let out = null;
  const vs = '#version 300 es\nin vec2 p; out vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0, 1); }';
  const fs = '#version 300 es\nprecision highp float; uniform sampler2D s; in vec2 uv; out vec4 o; void main(){ float a = texture(s, uv).a; o = vec4(a, a, a, 1.0); }';
  const label = (p) => gl.getAttachedShaders(p).map((s) => (gl.getShaderSource(s).match(/label:\S+ (\S+)/) || [])[1]).join('|');
  const orig = gl.drawElements, N = 256;
  gl.drawElements = function () {
    const p = gl.getParameter(gl.CURRENT_PROGRAM);
    if (!out && p && /shadow_ps20b/.test(label(p))) {
      const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE), prevFb = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), vp = gl.getParameter(gl.VIEWPORT);
      const mk = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; };
      const tp = gl.createProgram(); gl.attachShader(tp, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(tp, mk(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(tp, 0, 'p'); gl.linkProgram(tp);
      gl.activeTexture(gl.TEXTURE14); const tt = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tt); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tt, 0);
      const st = ['BLEND', 'DEPTH_TEST', 'STENCIL_TEST', 'SCISSOR_TEST', 'CULL_FACE'].map((n) => [n, gl.isEnabled(gl[n])]); st.forEach((x) => gl.disable(gl[x[0]]));
      const cm = gl.getParameter(gl.COLOR_WRITEMASK); gl.colorMask(true, true, true, true);
      gl.useProgram(tp); gl.uniform1i(gl.getUniformLocation(tp, 's'), 0); gl.viewport(0, 0, N, N);
      const smp = gl.getParameter(gl.SAMPLER_BINDING); gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null);
      const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING), tv = gl.createVertexArray(); gl.bindVertexArray(tv); const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const px = new Uint8Array(N * N * 4); const rf = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); gl.readPixels(0, 0, N, N, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rf);
      gl.bindSampler(0, smp); gl.bindVertexArray(vao); st.forEach((x) => { if (x[1]) gl.enable(gl[x[0]]); }); gl.colorMask(cm[0], cm[1], cm[2], cm[3]);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevFb); gl.viewport(vp[0], vp[1], vp[2], vp[3]); gl.useProgram(p); gl.activeTexture(prevActive);
      const cv = document.createElement('canvas'); cv.width = N; cv.height = N; const ctx = cv.getContext('2d'); const img = ctx.createImageData(N, N);
      for (let y = 0; y < N; y++) img.data.set(px.subarray((N - 1 - y) * N * 4, (N - y) * N * 4), y * N * 4);
      ctx.putImageData(img, 0, 0); out = cv.toDataURL('image/png');
    }
    return orig.apply(this, arguments);
  };
  await new Promise((r) => setTimeout(r, 1500)); gl.drawElements = orig; window.__rtt = out; return out ? 'got' : 'none';
})()
