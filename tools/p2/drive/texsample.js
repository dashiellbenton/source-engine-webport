// During the traced shader's first draw: sample each bound texture unit (0-7) through a test program into an 8x8 RGBA8 target, with the
// unit's own sampler state, and report the mean. Black from a texture that should have content means WebGL found it incomplete.
(async () => {
  const gl = GLctx, L = Module.p2lifted; let out = null;
  const vs = '#version 300 es\nin vec2 p; out vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0, 1); }';
  const fs = '#version 300 es\nprecision highp float; uniform sampler2D s; in vec2 uv; out vec4 o; void main(){ o = texture(s, uv); }';
  const orig = gl.drawElements;
  gl.drawElements = function () {
    if (L.tracing() && !out) {
      out = {};
      const save = { prog: gl.getParameter(gl.CURRENT_PROGRAM), fb: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), rfb: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), vp: gl.getParameter(gl.VIEWPORT),
        vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING), buf: gl.getParameter(gl.ARRAY_BUFFER_BINDING), blend: gl.isEnabled(gl.BLEND), depth: gl.isEnabled(gl.DEPTH_TEST), stencil: gl.isEnabled(gl.STENCIL_TEST), scissor: gl.isEnabled(gl.SCISSOR_TEST), cull: gl.isEnabled(gl.CULL_FACE), mask: gl.getParameter(gl.COLOR_WRITEMASK) };
      const mk = (t, s) => { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); return h; };
      const pr = gl.createProgram(); gl.attachShader(pr, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr);
      const tex = gl.createTexture(); const act = gl.getParameter(gl.ACTIVE_TEXTURE);
      gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 8, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const vao = gl.createVertexArray(); gl.bindVertexArray(vao); const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr);
      gl.useProgram(pr); gl.viewport(0, 0, 8, 8); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.CULL_FACE); gl.colorMask(true, true, true, true);
      for (let u = 0; u < 8; u++) {
        gl.activeTexture(gl.TEXTURE0 + u); const t = gl.getParameter(gl.TEXTURE_BINDING_2D);
        if (!t) { out[u] = null; continue; }
        gl.uniform1i(gl.getUniformLocation(pr, 's'), u); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const px = new Uint8Array(256); gl.readPixels(0, 0, 8, 8, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const m = [0, 0, 0, 0]; for (let i = 0; i < 256; i++) m[i & 3] += px[i];
        out[u] = { name: t.name, mean: m.map((v) => Math.round(v / 64)), minF: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER), base: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL), max: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL), sampler: !!gl.getParameter(gl.SAMPLER_BINDING) };
      }
      gl.activeTexture(act); gl.useProgram(save.prog); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, save.fb); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, save.rfb); gl.viewport(...save.vp);
      gl.bindVertexArray(save.vao); gl.bindBuffer(gl.ARRAY_BUFFER, save.buf); gl.colorMask(...save.mask);
      for (const [cap, on] of [[gl.BLEND, save.blend], [gl.DEPTH_TEST, save.depth], [gl.STENCIL_TEST, save.stencil], [gl.SCISSOR_TEST, save.scissor], [gl.CULL_FACE, save.cull]]) on ? gl.enable(cap) : gl.disable(cap);
      out.err = gl.getError();
    }
    return orig.apply(this, arguments);
  };
  L.traceShader(globalThis.__progName || 'solidenergy');
  await new Promise((r) => setTimeout(r, 1000));
  L.traceShader(null); gl.drawElements = orig;
  return JSON.stringify(out);
})()
