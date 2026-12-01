/* Schwarzschild ray geometry with an illustrative emitting layer inside the ISCO.
 * Photons that encounter the near side of the disk can cross the apparent shadow.
 * Radii are in GM/c². The ray geometry is static; only the emitting gas evolves.
 * Geometry: Luminet (1979), https://articles.adsabs.harvard.edu/pdf/1979A%26A....75..228L
 */
(function (global) {
  "use strict";

  const innerRadius = 2;
  const outerRadius = 28.5;
  const fieldWidth = 60;
  const inclination = 85 * Math.PI / 180;
  const stepsPerHalfOrbit = 144;
  const crossings = 3;

  // For a distant observer, each ray lies in a plane through the center.
  // At infinity u=1/r=0, u'=1/b. Integrate u''=3u²-u with RK4 in orbital angle.
  // Resolve the narrow interval near the photon sphere more finely.
  function makeOrbits() {
    const boundaries = [0, 4.9, 5.4, 30.0];
    const segments = [128, 256, 896];
    const stride = stepsPerHalfOrbit * crossings + 2;
    const values = new Float32Array((1 + segments.reduce((a, b) => a + b, 0)) * stride);
    const h = Math.PI / stepsPerHalfOrbit;
    function acceleration(u) { return u * (3 * u - 1); }
    let row = 0;
    for (let part = 0; part < segments.length; part++) {
      const rows = segments[part] + (part === segments.length - 1 ? 1 : 0);
      for (let j = 0; j < rows; j++, row++) {
        const b = boundaries[part] + j / segments[part] * (boundaries[part + 1] - boundaries[part]);
        let u = 0, v = 1 / Math.max(0.001, b);
        const start = row * stride;
        for (let k = 1; k < stride; k++) {
          const a1 = acceleration(u);
          const v2 = v + h * a1 / 2, a2 = acceleration(u + h * v / 2);
          const v3 = v + h * a2 / 2, a3 = acceleration(u + h * v2 / 2);
          const v4 = v + h * a3, a4 = acceleration(u + h * v3);
          u += h / 6 * (v + 2 * v2 + 2 * v3 + v4);
          v += h / 6 * (a1 + 2 * a2 + 2 * a3 + a4);
          if (u >= 0.5) {
            values.fill(0.5, start + k, start + stride);
            break;
          }
          if (u <= 0) break;
          values[start + k] = u;
        }
      }
    }
    function rowAt(b) {
      if (b < boundaries[1]) return b * segments[0] / boundaries[1];
      if (b < boundaries[2]) return segments[0] + (b - boundaries[1]) * segments[1] / (boundaries[2] - boundaries[1]);
      return segments[0] + segments[1] + (b - boundaries[2]) * segments[2] / (boundaries[3] - boundaries[2]);
    }
    return { values, stride, rowAt };
  }

  function makeTransferMap(width, height) {
    const { values, stride, rowAt } = makeOrbits();
    const map = new Uint8Array(width * height * 4);
    const behind = new Uint8Array(map.length);
    const si = Math.sin(inclination), ci = Math.cos(inclination);
    const scale = fieldWidth / width;
    // A tangent ray at the outer disk edge has the largest possible impact.
    const maxImpact = outerRadius / Math.sqrt(1 - 2 / outerRadius);
    for (let y = 0; y < height; y++) {
      const screenY = (y + 0.5 - height / 2) * scale;
      for (let x = 0; x < width; x++) {
        const screenX = (x + 0.5 - width / 2) * scale;
        const b = Math.sqrt(screenX * screenX + screenY * screenY);
        if (b > maxImpact) continue;
        const offset = (y * width + x) * 4;
        if (b === 0) continue;
        const phi = Math.atan2(ci, -si * screenY / b);
        const angle = phi * stepsPerHalfOrbit / Math.PI;
        const row = rowAt(b), lo = Math.floor(row), t = row - lo;
        let idx = lo * stride + Math.floor(angle);
        const f = angle - Math.floor(angle);
        // Follow each ray from the observer, including rays that eventually
        // enter the horizon. Its first intersection inside the disk is visible.
        let layer = map;
        for (let order = 0; order < crossings; order++, idx += stepsPerHalfOrbit) {
          const u0 = values[idx] * (1 - f) + values[idx + 1] * f;
          const u1 = values[idx + stride] * (1 - f) + values[idx + stride + 1] * f;
          const u = u0 * (1 - t) + u1 * t;
          if (u < 1 / outerRadius || u >= 1 / innerRadius) continue;
          // The radial momentum points outward toward the observer on the incoming leg
          // of the backwards ray. Store its sign for the inner gas redshift.
          const du = (values[idx + 1] - values[idx]) * (1 - t)
                   + (values[idx + stride + 1] - values[idx + stride]) * t;
          layer[offset + 3] = du >= 0 ? 128 : 0;
          const sinPhi = Math.sin(phi);
          const nx = sinPhi * screenX / b;
          const ny = -si * Math.cos(phi) + ci * sinPhi * screenY / b;
          const azi = (Math.atan2(ny, nx) / (2 * Math.PI) + 1 + order / 2) % 1;
          // Two 12-bit fields fit in RGB8. A zero radial code means no emitter.
          const rCode = 1 + Math.round((1 / u - innerRadius) / (outerRadius - innerRadius) * 4094);
          const aCode = Math.round(azi * 4095);
          layer[offset] = rCode >> 4;
          layer[offset + 1] = ((rCode & 15) << 4) | (aCode >> 8);
          layer[offset + 2] = aCode & 255;
          // The outer, translucent lip can reveal a second image of the disk.
          if (layer === behind || 1 / u <= 22) break;
          layer = behind;
        }
      }
    }
    // Compress each disk sample's radial footprint in the low seven alpha bits.
    // The footprint filters unresolved gas structure in the narrow returning image.
    function radiusAt(layer, offset) {
      const code = layer[offset] * 16 + (layer[offset + 1] >> 4);
      return code ? innerRadius + (code - 1) * (outerRadius - innerRadius) / 4094 : Infinity;
    }
    for (const layer of [map, behind]) {
      for (let offset = 4 * width; offset < layer.length - 4 * width; offset += 4) {
        const r = radiusAt(layer, offset);
        if (r === Infinity) continue;
        const dx = Math.min(Math.abs(radiusAt(layer, offset + 4) - r), Math.abs(radiusAt(layer, offset - 4) - r));
        const dy = Math.min(Math.abs(radiusAt(layer, offset + 4 * width) - r), Math.abs(radiusAt(layer, offset - 4 * width) - r));
        const footprint = Math.min(1, (dx + dy) / r);
        layer[offset + 3] |= Math.round(Math.sqrt(footprint) * 127);
      }
    }
    return { map, behind };
  }

  const vertex = `
    attribute vec2 position;
    varying highp vec2 uv;
    void main() {
      uv = position * .5 + .5;
      gl_Position = vec4(position, 0., 1.);
    }`;
  const scene = `
    precision highp float;
    varying highp vec2 uv;
    uniform sampler2D transfer, backTransfer;
    uniform float time, spin;
// Smooth variations carried around the orbit keep filaments continuous across the azimuth seam.
float gasHash(vec2 p) {
  vec3 q = fract(p.xyx * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float gasNoise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gasHash(cell), gasHash(cell + vec2(1.0, 0.0)), f.x),
             mix(gasHash(cell + vec2(0.0, 1.0)), gasHash(cell + vec2(1.0)), f.x), f.y);
}

const float ISCO_ANGULAR_SPEED = 1.48;

// A local gas overdensity carries a bright crest and a trailing underdense wake.
// Each has the circular orbital frequency at its guiding radius (in log(r/6M)).
float orbitingKnot(float h, float azimuth, float time, float center, float startAngle) {
  float dr = (h - center) / 0.15;
  float angle = azimuth - startAngle - time * ISCO_ANGULAR_SPEED * exp(-1.5 * center) + 0.19 * dr;
  float crest = exp(-0.52 * dr * dr - 8.5 * (1.0 - cos(angle)));
  float wake = exp(-0.37 * dr * dr - 3.6 * (1.0 - cos(angle + 0.68)));
  return 2.85 * crest - 1.42 * wake;
}

vec3 diskEmission(float r, float azimuth, float g, float time, float footprint) {
  float x = 6.0 / r;
  float h = log(r / 6.0);
  float omega = ISCO_ANGULAR_SPEED * x * sqrt(x);
  float phase = azimuth - time * omega;
  vec2 orbit = vec2(cos(phase), sin(phase));
  float flow = gasNoise(2.1 * orbit + vec2(2.7 * h, 9.3));
  float eddy = gasNoise(3.6 * orbit + vec2(3.0 * h + flow, 1.7));
  float lane = h + 0.16 * (flow - 0.5) + 0.054 * (eddy - 0.5)
             + 0.012 * sin(3.0 * phase + 7.2 * h);
  // Image-plane minification averages out fine structure on higher order images.
  float width = footprint * (1.0 + 0.06 * omega * abs(time));
  float drift = gasNoise(vec2(7.5 * lane + 2.6, 0.36 * orbit.y + 5.5));
  float warmOffset = (lane - 0.82) / 0.115;
  float dimOffset = (lane - 0.62) / 0.050;
  float wideLane = exp(-warmOffset * warmOffset);
  float darkLane = exp(-dimOffset * dimOffset);
  float broad = cos(18.9 * lane + 1.1 * sin(7.4 * lane + 0.35 * orbit.x) + 0.7);
  float strands = cos(48.0 * lane + 1.15 * sin(14.0 * lane - 0.32 * orbit.y) + 1.45 * drift);
  float threads = cos(103.0 * lane + 1.9 * sin(20.0 * lane + 0.38 * eddy) + 1.4 * drift);
  broad *= 1.0 - smoothstep(1.0, 3.1, 18.9 * width);
  strands *= 1.0 - smoothstep(1.0, 3.1, 48.0 * width);
  threads *= 1.0 - smoothstep(0.8, 3.1, 103.0 * width);
  float knots = orbitingKnot(h, azimuth, time, 0.26, -2.12)
              + orbitingKnot(h, azimuth, time, 0.68, 1.05)
              + orbitingKnot(h, azimuth, time, 0.93, -1.91)
              + orbitingKnot(h, azimuth, time, 1.19, 2.93);
  // Larger inhomogeneities shear through the long radial filaments.
  float streams = 0.68 * sin(2.0 * phase + 5.8 * h + 1.35 * flow)
                + 0.34 * sin(3.0 * phase - 7.1 * h + 0.90 * eddy);
  float gas = exp2(knots + streams + (0.61 * broad + 0.82 * strands) * (1.0 - 0.63 * wideLane)
                 + (0.38 + 0.29 * drift) * threads + 0.66 * (drift - 0.5)
                 + 0.79 * (flow - 0.5) + 0.41 * (eddy - 0.5)
                 + 1.28 * wideLane - 1.70 * darkLane);

  // Thin-disk flux outside the ISCO and a smooth continuation into the plunge.
  float flux = 17.65 * x * x * x * max(0.0, 1.0 - sqrt(x))
             + 0.72 * exp(-0.45 * max(r - 6.0, 0.0));
  float g2 = g * g;
  float intensity = 1.69 * flux * gas * g2 * g2;
  intensity *= 1.0 + 1.72 / (1.0 + 1.65 * intensity);
  // False color follows observed flux. Red persists at low intensities; only
  // Doppler-boosted filaments reach amber, yellow and a trace of white.
  float green = 0.002 + 0.061 * smoothstep(0.42, 2.30, intensity)
                      + 0.031 * smoothstep(2.4, 7.0, intensity);
  float blue = 0.0003 + 0.0012 * smoothstep(1.1, 3.5, intensity)
                      + 0.014 * smoothstep(3.5, 9.0, intensity);
  return intensity * vec3(1.0, green, blue);
}
    vec4 diskLayer(vec4 packedData, vec2 screen) {
      vec4 data = floor(packedData * 255. + .5);
      float rCode = 16. * data.r + floor(data.g / 16.);
      float radialSign = data.a >= 128. ? 1. : -1.;
      float footprint = mod(data.a, 128.) / 127.;
      footprint *= footprint;
      if (rCode < .5) {
        return vec4(0.);
      }
      float r = ${innerRadius.toFixed(1)} + (rCode - 1.) * (${(outerRadius - innerRadius).toFixed(1)} / 4094.);
      float azimuth = (mod(data.g, 16.) * 256. + data.b) * (6.2831853 / 4095.);
      // g=1/[u^t(1-Ωλ)], with Ω=r^(-3/2) and λ=-x sin(i).
      float lambda = -${Math.sin(inclination).toFixed(8)} * screen.x;
      float g;
      if (r >= 6.) {
        g = sqrt(1. - 3. / r) / (1. - lambda / (r * sqrt(r)));
      } else {
        // Equatorial plunge with E=sqrt(8/9) and L=sqrt(12) from the 6M orbit.
        float f = 1. - 2. / r;
        float ur = -pow(6. / r - 1., 1.5) / 3.;
        float kr = radialSign * sqrt(max(0., 1. - dot(screen, screen) * f / (r*r)));
        g = f / (sqrt(8./9.) - lambda * sqrt(12.) * f / (r*r) - kr * ur);
      }
      // The plunging layer absorbs background light. Its modeled dissipation
      // falls rapidly inside the innermost stable circular orbit.
      vec3 radiance = diskEmission(r, azimuth, g, time, footprint) * smoothstep(5.5, 6.3, r);
      float edge = 1. - smoothstep(22., ${outerRadius.toFixed(1)}, r);
      vec3 linear = 1. - exp(-radiance * 0.88);
      return vec4(linear * edge, edge);
    }
    void main() {
      vec2 pos = vec2(spin < 0. ? 1. - uv.x : uv.x, uv.y);
      vec2 screen = (pos - .5) * vec2(60., 60. * 3.4 / 5.6);
      vec4 sampleFront = texture2D(transfer, pos);
      vec4 front = diskLayer(sampleFront, screen);
      if (front.a < 1. && sampleFront.r > 0.) {
        vec4 back = diskLayer(texture2D(backTransfer, pos), screen);
        front += (1. - front.a) * back;
      }
      gl_FragColor = front;
    }`;

  const blur = `
    precision mediump float;
    varying highp vec2 uv;
    uniform sampler2D source;
    uniform vec2 stepUV;
    void main() {
      vec3 light = texture2D(source, uv).rgb * 0.227027;
      light += (texture2D(source, uv + stepUV * 1.384615).rgb +
                texture2D(source, uv - stepUV * 1.384615).rgb) * 0.316216;
      light += (texture2D(source, uv + stepUV * 3.230769).rgb +
                texture2D(source, uv - stepUV * 3.230769).rgb) * 0.070270;
      gl_FragColor = vec4(light, 1.);
    }`;

  const composite = `
    precision mediump float;
    varying highp vec2 uv;
    uniform sampler2D source, halo;
    uniform vec2 imageSize;
    vec3 toSRGB(vec3 v) {
      return mix(v * 12.92, 1.055 * pow(max(v, 0.), vec3(1. / 2.4)) - .055,
                 step(vec3(.0031308), v));
    }
    void main() {
      vec4 base = texture2D(source, uv);
      // Layer the silhouette below near-side gas. Unlit pixels keep the
      // capture region black even when the page's sky or disk bloom is bright.
      float impact = length((uv - .5) * imageSize) * (60. / imageSize.x);
      float halfPixel = 30. / imageSize.x;
      float shadow = 1. - smoothstep(sqrt(27.) - halfPixel, sqrt(27.) + halfPixel, impact);
      float lit = smoothstep(0., .015, max(base.r, max(base.g, base.b)));
      vec3 glow = texture2D(halo, uv).rgb * (.028 * mix(1., lit, shadow));
      vec3 rgb = toSRGB(base.rgb / max(.001, base.a) + glow) * base.a
               + toSRGB(glow) * (1. - base.a);
      float a = max(base.a, max(rgb.r, max(rgb.g, rgb.b)));
      gl_FragColor = vec4(min(rgb, vec3(1.)), max(shadow, min(a, 1.)));
    }`;

  function makeProgram(gl, fragment) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader) || "Black hole shader failed to compile");
      }
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.bindAttribLocation(program, 0, "position");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || "Black hole shader failed to link");
    }
    return program;
  }

  function createBlackHoleRaytracer(options) {
    const mobile = Boolean(options && options.mobile);
    const canvas = document.createElement("canvas");
    const width = mobile ? 448 : 728;
    const height = Math.round(width * 3.4 / 5.6);
    canvas.width = width;
    canvas.height = height;
    const gl = canvas.getContext("webgl", {
      alpha: true, premultipliedAlpha: true, antialias: false,
      depth: false, stencil: false, powerPreference: "low-power", preserveDrawingBuffer: true
    });
    if (!gl) return null;
    const geometry = makeProgram(gl, scene);
    const gaussian = makeProgram(gl, blur);
    const display = makeProgram(gl, composite);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.BLEND);
    gl.disable(gl.DITHER);
    function texture(w, h, pixels, filter) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return tex;
    }
    function target(w, h) {
      const tex = texture(w, h, null, gl.LINEAR);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error("Black hole render target unavailable");
      }
      return { tex, fb, w, h };
    }
    const { map, behind } = makeTransferMap(width, height);
    const transfer = texture(width, height, map, gl.NEAREST);
    const backTransfer = texture(width, height, behind, gl.NEAREST);
    const disk = target(width, height);
    const smallW = Math.ceil(width / 4), smallH = Math.ceil(height / 4);
    const horizontal = target(smallW, smallH), glow = target(smallW, smallH);
    const screen = { fb: null, w: width, h: height };
    const clock = gl.getUniformLocation(geometry, "time");
    const sense = gl.getUniformLocation(geometry, "spin");
    const step = gl.getUniformLocation(gaussian, "stepUV");
    gl.useProgram(geometry);
    gl.uniform1i(gl.getUniformLocation(geometry, "backTransfer"), 1);
    gl.useProgram(display);
    gl.uniform1i(gl.getUniformLocation(display, "halo"), 1);
    gl.uniform2f(gl.getUniformLocation(display, "imageSize"), width, height);
    function pass(program, output, input) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, output.fb);
      gl.viewport(0, 0, output.w, output.h);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, input);
    }
    let last = -Infinity, lastSpin = 0;
    return {
      canvas,
      render(time, spin = 1) {
        if (gl.isContextLost()) throw new Error("Black hole WebGL context lost");
        if (spin === lastSpin && time >= last && time - last < 1 / (mobile ? 16 : 24)) return canvas;
        last = time;
        lastSpin = spin;
        pass(geometry, disk, transfer);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, backTransfer);
        gl.uniform1f(clock, time);
        gl.uniform1f(sense, spin);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        pass(gaussian, horizontal, disk.tex);
        gl.uniform2f(step, 1 / smallW, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        pass(gaussian, glow, horizontal.tex);
        gl.uniform2f(step, 0, 1 / smallH);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        pass(display, screen, disk.tex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, glow.tex);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return canvas;
      }
    };
  }

  global.createBlackHoleRaytracer = createBlackHoleRaytracer;
})(window);
