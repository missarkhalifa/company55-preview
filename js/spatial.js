/**
 * Depth-map parallax renderer (Three.js).
 * Foreground (masked subject) offsets more than the inpainted background.
 */
(function (global) {
  const VERT = /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;

  const FRAG = /* glsl */ `
    precision highp float;
    uniform sampler2D uPhoto;
    uniform sampler2D uBg;
    uniform sampler2D uDepth;
    uniform sampler2D uMask;
    uniform vec2 uTilt;
    uniform float uStrength;
    uniform float uFgBoost;
    uniform vec2 uCoverScale;
    uniform vec2 uCoverOffset;
    varying vec2 vUv;

    float sampleDepth(vec2 uv) {
      return texture2D(uDepth, uv).r;
    }

    vec2 coverUV(vec2 uv) {
      return uv * uCoverScale + uCoverOffset;
    }

    void main() {
      vec2 base = coverUV(vUv);
      // Outside cover: soft letterbox
      if (base.x < 0.0 || base.x > 1.0 || base.y < 0.0 || base.y > 1.0) {
        gl_FragColor = vec4(0.04, 0.04, 0.035, 1.0);
        return;
      }

      float d = sampleDepth(clamp(base, 0.001, 0.999));
      // Relative depth around mid — near (bright) moves with tilt
      float rel = d - 0.45;
      vec2 bgOff = uTilt * rel * uStrength;
      vec2 fgOff = uTilt * rel * uStrength * uFgBoost;

      vec2 bgUv = clamp(base + bgOff, 0.001, 0.999);
      vec2 fgUv = clamp(base + fgOff, 0.001, 0.999);

      vec3 bg = texture2D(uBg, bgUv).rgb;
      vec3 fg = texture2D(uPhoto, fgUv).rgb;
      float m = texture2D(uMask, fgUv).r;
      // Soften mask sampling with a tiny center sample for edge stability
      m = max(m, texture2D(uMask, clamp(base + fgOff * 0.85, 0.001, 0.999)).r * 0.65);

      vec3 color = mix(bg, fg, smoothstep(0.08, 0.82, m));
      // Keep photographic contrast; mild filmic lift
      color = pow(color, vec3(0.97));
      gl_FragColor = vec4(color, 1.0);
    }
  `;

  function coverParams(imgW, imgH, viewW, viewH) {
    const imgAspect = imgW / imgH;
    const viewAspect = viewW / viewH;
    let scaleX = 1;
    let scaleY = 1;
    if (viewAspect > imgAspect) {
      scaleY = viewAspect / imgAspect;
    } else {
      scaleX = imgAspect / viewAspect;
    }
    return {
      scale: [scaleX, scaleY],
      offset: [(1 - scaleX) / 2, (1 - scaleY) / 2],
    };
  }

  class SpatialScene {
    constructor(canvas, assets) {
      this.canvas = canvas;
      this.assets = assets;
      this.tilt = { x: 0, y: 0 };
      this.target = { x: 0, y: 0 };
      this.active = false;
      this.ready = false;
      this._raf = 0;

      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;

      this.scene = new THREE.Scene();
      this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

      this.uniforms = {
        uPhoto: { value: null },
        uBg: { value: null },
        uDepth: { value: null },
        uMask: { value: null },
        uTilt: { value: new THREE.Vector2(0, 0) },
        uStrength: { value: 0.055 },
        uFgBoost: { value: 1.85 },
        uCoverScale: { value: new THREE.Vector2(1, 1) },
        uCoverOffset: { value: new THREE.Vector2(0, 0) },
      };

      this.material = new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: VERT,
        fragmentShader: FRAG,
        depthTest: false,
        depthWrite: false,
      });

      const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
      this.scene.add(quad);

      this._onResize = () => this.resize();
      window.addEventListener("resize", this._onResize);
    }

    async load(baseUrl) {
      const loader = new THREE.TextureLoader();
      const loadTex = (rel, opts = {}) =>
        new Promise((resolve, reject) => {
          loader.load(
            baseUrl + rel,
            (tex) => {
              tex.colorSpace = opts.colorSpace || THREE.NoColorSpace;
              tex.minFilter = THREE.LinearFilter;
              tex.magFilter = THREE.LinearFilter;
              tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
              tex.generateMipmaps = false;
              resolve(tex);
            },
            undefined,
            reject
          );
        });

      const [photo, bg, depth, mask] = await Promise.all([
        loadTex(this.assets.photo, { colorSpace: THREE.SRGBColorSpace }),
        loadTex(this.assets.background, { colorSpace: THREE.SRGBColorSpace }),
        loadTex(this.assets.depth),
        loadTex(this.assets.mask),
      ]);

      this.uniforms.uPhoto.value = photo;
      this.uniforms.uBg.value = bg;
      this.uniforms.uDepth.value = depth;
      this.uniforms.uMask.value = mask;
      this.imgW = this.assets.width;
      this.imgH = this.assets.height;
      this.ready = true;
      this.resize();
      return this;
    }

    resize() {
      const parent = this.canvas.parentElement;
      const w = parent.clientWidth || window.innerWidth;
      const h = parent.clientHeight || window.innerHeight;
      this.renderer.setSize(w, h, false);
      if (this.imgW && this.imgH) {
        const c = coverParams(this.imgW, this.imgH, w, h);
        this.uniforms.uCoverScale.value.set(c.scale[0], c.scale[1]);
        this.uniforms.uCoverOffset.value.set(c.offset[0], c.offset[1]);
      }
    }

    setTilt(x, y) {
      this.target.x = x;
      this.target.y = y;
    }

    getTilt() {
      return { x: this.tilt.x, y: this.tilt.y };
    }

    getUniforms() {
      return {
        tilt: this.uniforms.uTilt.value.toArray(),
        strength: this.uniforms.uStrength.value,
        fgBoost: this.uniforms.uFgBoost.value,
      };
    }

    /** Immediate tilt for tests (skips lerp). */
    setTiltImmediate(x, y) {
      this.target.x = x;
      this.target.y = y;
      this.tilt.x = x;
      this.tilt.y = y;
      this.uniforms.uTilt.value.set(x, y);
      if (this.ready) this.renderer.render(this.scene, this.camera);
    }

    start() {
      if (this.active) return;
      this.active = true;
      const tick = () => {
        if (!this.active) return;
        this._raf = requestAnimationFrame(tick);
        // Low-pass / lerp
        this.tilt.x += (this.target.x - this.tilt.x) * 0.12;
        this.tilt.y += (this.target.y - this.tilt.y) * 0.12;
        this.uniforms.uTilt.value.set(this.tilt.x, this.tilt.y);
        this.renderer.render(this.scene, this.camera);
      };
      tick();
    }

    stop() {
      this.active = false;
      if (this._raf) cancelAnimationFrame(this._raf);
    }

    dispose() {
      this.stop();
      window.removeEventListener("resize", this._onResize);
      this.material.dispose();
      this.renderer.dispose();
    }
  }

  global.SpatialScene = SpatialScene;
})(window);
