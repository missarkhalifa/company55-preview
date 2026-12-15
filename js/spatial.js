/**
 * Depth-map parallax renderer (Three.js).
 * Full-bleed cover-fit with mask-centroid focus + FG/BG depth offsets.
 */
(function (global) {
  const VERT = /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `;

  // Colors are treated as display-ready sRGB bytes (NoColorSpace / no tone map).
  // Do not pow()/gamma in the shader — that caused the red/orange cast.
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

    vec2 coverUV(vec2 uv) {
      return uv * uCoverScale + uCoverOffset;
    }

    void main() {
      vec2 base = coverUV(vUv);
      base = clamp(base, 0.001, 0.999);

      float d = texture2D(uDepth, base).r;
      float rel = d - 0.45;
      vec2 bgOff = uTilt * rel * uStrength;
      vec2 fgOff = uTilt * rel * uStrength * uFgBoost;

      vec2 bgUv = clamp(base + bgOff, 0.001, 0.999);
      vec2 fgUv = clamp(base + fgOff, 0.001, 0.999);

      vec3 bg = texture2D(uBg, bgUv).rgb;
      vec3 fg = texture2D(uPhoto, fgUv).rgb;
      float m = texture2D(uMask, fgUv).r;
      m = max(m, texture2D(uMask, clamp(base + fgOff * 0.85, 0.001, 0.999)).r * 0.65);

      vec3 color = mix(bg, fg, smoothstep(0.08, 0.82, m));
      gl_FragColor = vec4(color, 1.0);
    }
  `;

  /**
   * object-fit: cover in UV space, focused on (focusX, focusY) in image UV [0..1],
   * with overscan so parallax never reveals edges.
   */
  function coverParams(imgW, imgH, viewW, viewH, focusX, focusY, overscan) {
    const imgAspect = imgW / Math.max(imgH, 1);
    const viewAspect = viewW / Math.max(viewH, 1);
    let scaleX;
    let scaleY;
    if (viewAspect > imgAspect) {
      // Viewport wider than image → crop top/bottom
      scaleX = 1;
      scaleY = imgAspect / viewAspect;
    } else {
      // Viewport taller/narrower → crop left/right
      scaleX = viewAspect / imgAspect;
      scaleY = 1;
    }
    const z = overscan || 1.08;
    scaleX /= z;
    scaleY /= z;

    let offsetX = focusX - 0.5 * scaleX;
    let offsetY = focusY - 0.5 * scaleY;
    offsetX = Math.max(0, Math.min(1 - scaleX, offsetX));
    offsetY = Math.max(0, Math.min(1 - scaleY, offsetY));

    return { scale: [scaleX, scaleY], offset: [offsetX, offsetY] };
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  /** Mask centroid in Three texture UV space (flipY-aware: origin bottom-left). */
  async function maskCentroidFromUrl(url) {
    try {
      const img = await loadImage(url);
      const c = document.createElement("canvas");
      const maxEdge = 256;
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
      let sx = 0;
      let sy = 0;
      let w = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const a = data[(y * width + x) * 4];
          if (a > 40) {
            sx += x * a;
            sy += y * a;
            w += a;
          }
        }
      }
      if (!w) return { x: 0.5, y: 0.5 };
      // Canvas Y is top-down; Three TextureLoader flipY → UV Y bottom-up
      return { x: sx / w / width, y: 1 - sy / w / height };
    } catch (_) {
      return { x: 0.5, y: 0.5 };
    }
  }

  class SpatialScene {
    constructor(canvas, assets, options = {}) {
      this.canvas = canvas;
      this.assets = assets;
      this.focus = { x: 0.5, y: 0.5 };
      this.overscan = options.overscan != null ? options.overscan : 1.1;
      this.tilt = { x: 0, y: 0 };
      this.target = { x: 0, y: 0 };
      this.active = false;
      this.ready = false;
      this._raf = 0;

      // Disable Three color management so JPEG bytes display as authored.
      if (THREE.ColorManagement) {
        THREE.ColorManagement.enabled = false;
      }

      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setClearColor(0x0c0c0b, 1);
      this.renderer.toneMapping = THREE.NoToneMapping;
      // No output conversion — textures are NoColorSpace display-referred sRGB bytes
      if ("outputColorSpace" in this.renderer) {
        this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace || THREE.NoColorSpace;
      }
      if ("outputEncoding" in this.renderer) {
        this.renderer.outputEncoding = THREE.LinearEncoding;
      }

      this.scene = new THREE.Scene();
      this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

      this.uniforms = {
        uPhoto: { value: null },
        uBg: { value: null },
        uDepth: { value: null },
        uMask: { value: null },
        uTilt: { value: new THREE.Vector2(0, 0) },
        uStrength: { value: 0.045 },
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
        toneMapped: false,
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
              // Photo/bg: NoColorSpace so values stay display-referred (match original JPG).
              // Depth/mask: also NoColorSpace (data textures).
              tex.colorSpace = opts.colorSpace != null ? opts.colorSpace : THREE.NoColorSpace;
              if ("encoding" in tex) tex.encoding = THREE.LinearEncoding;
              tex.minFilter = THREE.LinearFilter;
              tex.magFilter = THREE.LinearFilter;
              tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
              tex.generateMipmaps = false;
              tex.flipY = true;
              resolve(tex);
            },
            undefined,
            reject
          );
        });

      const maskUrl = baseUrl + this.assets.mask;
      const [photo, bg, depth, mask, focus] = await Promise.all([
        loadTex(this.assets.photo, { colorSpace: THREE.NoColorSpace }),
        loadTex(this.assets.background, { colorSpace: THREE.NoColorSpace }),
        loadTex(this.assets.depth, { colorSpace: THREE.NoColorSpace }),
        loadTex(this.assets.mask, { colorSpace: THREE.NoColorSpace }),
        maskCentroidFromUrl(maskUrl),
      ]);

      this.focus = focus;
      this.uniforms.uPhoto.value = photo;
      this.uniforms.uBg.value = bg;
      this.uniforms.uDepth.value = depth;
      this.uniforms.uMask.value = mask;
      this.imgW = this.assets.width || photo.image.width;
      this.imgH = this.assets.height || photo.image.height;
      this.ready = true;
      this.resize();
      this.renderer.render(this.scene, this.camera);
      this.canvas.classList.add("is-ready");
      return this;
    }

    resize() {
      const parent = this.canvas.parentElement;
      const w = parent.clientWidth || window.innerWidth;
      const h = parent.clientHeight || window.innerHeight;
      this.renderer.setSize(w, h, false);
      if (this.imgW && this.imgH) {
        const c = coverParams(
          this.imgW,
          this.imgH,
          w,
          h,
          this.focus.x,
          this.focus.y,
          this.overscan
        );
        this.uniforms.uCoverScale.value.set(c.scale[0], c.scale[1]);
        this.uniforms.uCoverOffset.value.set(c.offset[0], c.offset[1]);
        if (this.ready) this.renderer.render(this.scene, this.camera);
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
        coverScale: this.uniforms.uCoverScale.value.toArray(),
        coverOffset: this.uniforms.uCoverOffset.value.toArray(),
        focus: { ...this.focus },
      };
    }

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
