/* Opaque equatorial disk, circular geodesics outside the Schwarzschild ISCO.
 * Radii are in GM/c². The ray geometry is static; only the emitting gas evolves.
 * Geometry: Luminet (1979), https://articles.adsabs.harvard.edu/pdf/1979A%26A....75..228L
 */
(function (global) {
  "use strict";

  const innerRadius = 6;
  const outerRadius = 26;
  const fieldWidth = 60;
  const inclination = 78 * Math.PI / 180;
  const roll = 5 * Math.PI / 180;
  const criticalImpact = Math.sqrt(27);
  const stepsPerHalfOrbit = 144;
  const crossings = 3;

  // For a distant observer, each ray lies in a plane through the center.
  // At infinity u=1/r=0, u'=1/b. Integrate u''=3u²-u with RK4 in orbital angle.
  // Resolve the narrow interval near the photon sphere more finely.
  function makeOrbits() {
    const boundaries = [0, 4.9, 5.4, 27.2];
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
    const si = Math.sin(inclination), ci = Math.cos(inclination);
    const cosRoll = Math.cos(roll), sinRoll = Math.sin(roll);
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
        map[offset + 3] = b < criticalImpact ? 128 : 0;
        if (b === 0) continue;
        const diskX = screenX * cosRoll + screenY * sinRoll;
        const diskY = screenY * cosRoll - screenX * sinRoll;
        const phi = Math.atan2(ci, -si * diskY / b);
        const angle = phi * stepsPerHalfOrbit / Math.PI;
        const row = rowAt(b), lo = Math.floor(row), t = row - lo;
        let idx = lo * stride + Math.floor(angle);
        const f = angle - Math.floor(angle);
        // Follow each ray from the observer, including rays that eventually
        // enter the horizon. Its first intersection inside the disk is visible.
        for (let order = 0; order < crossings; order++, idx += stepsPerHalfOrbit) {
          const u0 = values[idx] * (1 - f) + values[idx + 1] * f;
          const u1 = values[idx + stride] * (1 - f) + values[idx + stride + 1] * f;
          const u = u0 * (1 - t) + u1 * t;
          if (u < 1 / outerRadius || u > 1 / innerRadius) continue;
          const sinPhi = Math.sin(phi);
          const nx = sinPhi * diskX / b;
          const ny = -si * Math.cos(phi) + ci * sinPhi * diskY / b;
          const azi = (Math.atan2(ny, nx) / (2 * Math.PI) + 1 + order / 2) % 1;
          // Two 12-bit fields fit in RGB8. A zero radial code means no emitter.
          const rCode = 1 + Math.round((1 / u - innerRadius) / (outerRadius - innerRadius) * 4094);
          const aCode = Math.round(azi * 4095);
          map[offset] = rCode >> 4;
          map[offset + 1] = ((rCode & 15) << 4) | (aCode >> 8);
          map[offset + 2] = aCode & 255;
          break;
        }
      }
    }
    // Compress each disk sample's radial footprint in the low seven alpha bits.
    // The footprint filters unresolved gas structure in the narrow returning image.
    function radiusAt(offset) {
      const code = map[offset] * 16 + (map[offset + 1] >> 4);
      return code ? innerRadius + (code - 1) * (outerRadius - innerRadius) / 4094 : Infinity;
    }
    for (let offset = 4 * width; offset < map.length - 4 * width; offset += 4) {
      const r = radiusAt(offset);
      if (r === Infinity) continue;
      const dx = Math.min(Math.abs(radiusAt(offset + 4) - r), Math.abs(radiusAt(offset - 4) - r));
      const dy = Math.min(Math.abs(radiusAt(offset + 4 * width) - r), Math.abs(radiusAt(offset - 4 * width) - r));
      const footprint = Math.min(1, (dx + dy) / r);
      map[offset + 3] |= Math.round(Math.sqrt(footprint) * 127);
    }
    return map;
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
    uniform sampler2D transfer;
    uniform float time, spin;
// Smooth value noise in the rest frame of the emitting gas.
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

vec3 diskEmission(float r, float azimuth, float g, float time, float footprint) {
  float x = 6.0 / r;
  float h = log(r / 6.0);
  float omega = 0.59 * x * sqrt(x);
  float phase = azimuth - time * omega;
  // Orbit coordinates wrap continuously. Vortices bend the finer gas filaments.
  vec2 orbit = vec2(cos(phase), sin(phase));
  float cloud = gasNoise(orbit * (2.0 + 2.8 * h) + vec2(10.3, 6.8));
  float eddy = gasNoise(orbit * (3.7 + 1.8 * h) + vec2(1.6 * cloud, 4.4 * h));
  float folds = gasNoise(orbit * 4.1 + vec2(8.0 * h - 1.9 * cloud, 4.3 * h + eddy));
  float lanes = gasNoise(orbit * 4.8 + vec2(19.0 * h + 1.7 * folds, 5.4 * h - eddy));
  float wisps = gasNoise(orbit * 6.8 + vec2(36.0 * h + 1.8 * lanes, 11.4 * h + folds));

  // Average out detail smaller than a pixel in the highly compressed disk images.
  float shear = 1.5 * omega * time;
  float broad = (cloud - 0.5) * (1.0 - smoothstep(0.20, 0.80, (4.0 + 3.0 * shear) * footprint));
  float medium = (folds - 0.5) * (1.0 - smoothstep(0.20, 0.90, (9.0 + 4.0 * shear) * footprint));
  float narrow = (lanes - 0.5) * (1.0 - smoothstep(0.16, 0.75, (20.0 + 5.0 * shear) * footprint));
  float fine = (wisps - 0.5) * (1.0 - smoothstep(0.12, 0.66, (38.0 + 7.0 * shear) * footprint));
  // Slightly sharper ridges survive on the primary arc, but average away in the narrow underside.
  float localFilament = mix(lanes, wisps, 0.27);
  float filament = 1.0 - smoothstep(0.035, 0.20, abs(localFilament - 0.52));
  float resolved = 1.0 - smoothstep(0.28, 0.93, (18.0 + 2.5 * shear) * footprint);
  float gas = exp2(2.0 * broad + 1.40 * medium + 1.06 * narrow + 0.58 * fine
                 + 0.52 * (filament - 0.42) * resolved);

  // Newtonian zero-torque thin-disk flux normalized at its maximum outside 6M.
  // Display the shifted effective temperature as ember, copper and warm white.
  float flux = 17.65 * x * x * x * max(0.0, 1.0 - sqrt(x));
  float temperature = g * pow(max(0.0001, flux * gas), 0.25);
  vec3 color = mix(vec3(0.90, 0.048, 0.009), vec3(1.0, 0.27, 0.044),
                   smoothstep(0.42, 0.94, temperature));
  color = mix(color, vec3(1.0, 0.80, 0.57), smoothstep(0.92, 1.42, temperature));
  float g2 = g * g;
  return color * (1.85 * flux * gas * g2 * g2);
}
    void main() {
      vec2 pos = vec2(spin < 0. ? 1. - uv.x : uv.x, uv.y);
      vec4 data = floor(texture2D(transfer, pos) * 255. + .5);
      float rCode = 16. * data.r + floor(data.g / 16.);
      float captured = step(128., data.a);
      float footprint = mod(data.a, 128.) / 127.;
      footprint *= footprint;
      if (rCode < .5) {
        gl_FragColor = vec4(0., 0., 0., captured);
        return;
      }
      float r = 6. + (rCode - 1.) * (20. / 4094.);
      float azimuth = (mod(data.g, 16.) * 256. + data.b) * (6.2831853 / 4095.);
      vec2 screen = (pos - .5) * vec2(60., 60. * 3.4 / 5.6);
      float x = dot(screen, vec2(0.9961947, 0.0871557));
      // g=1/[u^t(1-Ωλ)], with Ω=r^(-3/2) and λ=-x sin(i).
      float g = sqrt(1. - 3. / r) / (1. + 0.9781476 * x / (r * sqrt(r)));
      vec3 radiance = diskEmission(r, azimuth, g, time, footprint);
      float edge = 1. - smoothstep(21., 26., r);
      vec3 linear = 1. - exp(-radiance * 0.88);
      gl_FragColor = vec4(linear * edge, mix(captured, 1., edge));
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
    vec3 toSRGB(vec3 v) {
      return mix(v * 12.92, 1.055 * pow(max(v, 0.), vec3(1. / 2.4)) - .055,
                 step(vec3(.0031308), v));
    }
    void main() {
      vec4 base = texture2D(source, uv);
      vec3 glow = texture2D(halo, uv).rgb * .028;
      vec3 rgb = toSRGB(base.rgb / max(.001, base.a) + glow) * base.a
               + toSRGB(glow) * (1. - base.a);
      // Premultiplied display RGB and the least extra coverage needed for
      // optical bloom over the page's star field.
      float a = max(base.a, max(rgb.r, max(rgb.g, rgb.b)));
      gl_FragColor = vec4(min(rgb, vec3(1.)), min(a, 1.));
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
    const transfer = texture(width, height, makeTransferMap(width, height), gl.NEAREST);
    const disk = target(width, height);
    const smallW = Math.ceil(width / 4), smallH = Math.ceil(height / 4);
    const horizontal = target(smallW, smallH), glow = target(smallW, smallH);
    const screen = { fb: null, w: width, h: height };
    const clock = gl.getUniformLocation(geometry, "time");
    const sense = gl.getUniformLocation(geometry, "spin");
    const step = gl.getUniformLocation(gaussian, "stepUV");
    gl.useProgram(display);
    gl.uniform1i(gl.getUniformLocation(display, "halo"), 1);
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
