// First draw whose program label contains window.__prog: its pc[0..31] uniforms, blend/depth state, bound 2D textures (sampled means through
// a test program), and the fragment shader source. Result in window.__probe. window.__progSkip = n skips the first n matching draws.
(async () => {
  const gl = GLctx, want = window.__prog; let out = null;
  const vs = '#version 300 es\nin vec2 p; out vec2 uv; void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0, 1); }';
  const fs = '#version 300 es\nprecision highp float; uniform sampler2D s; in vec2 uv; out vec4 o; void main(){ o = texture(s, uv); }';
  const label = (p) => gl.getAttachedShaders(p).map((s) => (gl.getShaderSource(s).match(/label:\S+ (\S+)/) || [])[1]).join('|');
  const orig = gl.drawElements;
  gl.drawElements = function () {
    const p = gl.getParameter(gl.CURRENT_PROGRAM);
    if (!out && p && label(p).indexOf(want) >= 0 && (window.__progSkip = (window.__progSkip | 0) - 1) < 0) {
      const pc = {}; for (let i = 0; i < 32; i++) { const l = gl.getUniformLocation(p, 'pc[' + i + ']'); if (l) pc[i] = Array.from(gl.getUniform(p, l)).map((x) => +x.toPrecision(4)); }
      const st = { blend: gl.isEnabled(gl.BLEND), src: gl.getParameter(gl.BLEND_SRC_RGB), dst: gl.getParameter(gl.BLEND_DST_RGB), eq: gl.getParameter(gl.BLEND_EQUATION_RGB), depthFunc: gl.getParameter(gl.DEPTH_FUNC), depthMask: gl.getParameter(gl.DEPTH_WRITEMASK), colorMask: gl.getParameter(gl.COLOR_WRITEMASK), stencil: gl.isEnabled(gl.STENCIL_TEST) };
      const samplers = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(p, i); if (/sampler/i.test(u.name) || u.type === gl.SAMPLER_2D || u.type === gl.SAMPLER_2D_SHADOW || u.type === gl.SAMPLER_CUBE || u.type === gl.SAMPLER_3D) samplers[u.name] = [gl.getUniform(p, gl.getUniformLocation(p, u.name)), u.type]; }
      const fsrc = gl.getAttachedShaders(p).map((s) => gl.getShaderSource(s))[1];
      out = { label: label(p), pc, st, samplers, fs: fsrc };
      // sample each unit's 2D texture
      const prevProg = p, prevActive = gl.getParameter(gl.ACTIVE_TEXTURE), prevFb = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), vp = gl.getParameter(gl.VIEWPORT);
      const mk = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; };
      const tp = gl.createProgram(); gl.attachShader(tp, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(tp, mk(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(tp, 0, 'p'); gl.linkProgram(tp);
      const tt = gl.createTexture(); gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, tt); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 8, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tt, 0);
      const means = {};
      gl.useProgram(tp); gl.viewport(0, 0, 8, 8);
      const blend = gl.isEnabled(gl.BLEND), depth = gl.isEnabled(gl.DEPTH_TEST), stc = gl.isEnabled(gl.STENCIL_TEST), sc = gl.isEnabled(gl.SCISSOR_TEST); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.SCISSOR_TEST);
      const cm = gl.getParameter(gl.COLOR_WRITEMASK); gl.colorMask(true, true, true, true);
      const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING), tvao = gl.createVertexArray(); gl.bindVertexArray(tvao); const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      for (let u = 0; u < 8; u++) {
        gl.activeTexture(gl.TEXTURE0 + u); const t = gl.getParameter(gl.TEXTURE_BINDING_2D); if (!t) continue;
        gl.uniform1i(gl.getUniformLocation(tp, 's'), u); gl.drawArrays(gl.TRIANGLES, 0, 3);
        const px = new Uint8Array(256); gl.readBuffer(gl.COLOR_ATTACHMENT0); const rf = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb); gl.readPixels(0, 0, 8, 8, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rf);
        const m = [0, 0, 0, 0]; for (let i = 0; i < 256; i++) m[i & 3] += px[i] / 64; means[u] = m.map(Math.round);
      }
      gl.bindVertexArray(vao); gl.colorMask(cm[0], cm[1], cm[2], cm[3]); if (blend) gl.enable(gl.BLEND); if (depth) gl.enable(gl.DEPTH_TEST); if (stc) gl.enable(gl.STENCIL_TEST); if (sc) gl.enable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevFb); gl.viewport(vp[0], vp[1], vp[2], vp[3]); gl.useProgram(prevProg); gl.activeTexture(prevActive);
      out.tex = means;
    }
    return orig.apply(this, arguments);
  };
  await new Promise((r) => setTimeout(r, 1500)); gl.drawElements = orig; window.__probe = out; return out ? 'got' : 'none';
})()
