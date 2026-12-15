(function () {
  const COPY = {
    "graphite-wrist": {
      eyebrow: "Selected work",
      title: "Carl’s Paracord.",
      body: "A study in photographic depth — tilt the phone, or move the cursor, and the frame shifts in space.",
      hero: true,
    },
    "azul-studio": {
      eyebrow: "Azul 550",
      title: "Form in the weave.",
      body: "Pattern, knot, and tension — held in one cord.",
    },
    "colonel-wrist": {
      eyebrow: "Colonel",
      title: "Worn, not displayed.",
      body: "Camouflage braid against cloth and metal.",
    },
    "giftbox-campaign": {
      eyebrow: "Gift box",
      title: "From hand to hand.",
      body: "Packaging as part of the product story.",
    },
  };

  /** Resolve relative to this HTML document (works on GitHub Pages subpaths). */
  function assetUrl(rel) {
    return new URL(rel, window.location.href).toString();
  }

  function isTouchDevice() {
    return (
      window.matchMedia("(hover: none) and (pointer: coarse)").matches ||
      navigator.maxTouchPoints > 0
    );
  }

  function supportsDeviceOrientation() {
    return typeof window.DeviceOrientationEvent !== "undefined";
  }

  const state = {
    scenes: [],
    motion: null,
    gyroOn: false,
  };

  function syncTilt(x, y) {
    for (const s of state.scenes) {
      if (s.scene) s.scene.setTilt(x, y);
    }
  }

  function setupObserver() {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rec = state.scenes.find((s) => s.section === entry.target);
          if (!rec || !rec.scene) continue;
          if (entry.isIntersecting && entry.intersectionRatio > 0.2) {
            rec.scene.start();
          } else {
            rec.scene.stop();
          }
        }
      },
      { threshold: [0, 0.2, 0.5] }
    );
    for (const s of state.scenes) io.observe(s.section);
  }

  function setupGyroControl() {
    const btn = document.getElementById("spatial-toggle");
    if (!btn) return;

    const show = isTouchDevice() && supportsDeviceOrientation();
    if (!show) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;

    const enable = async (silent) => {
      if (state.gyroOn || state.gyroPending) return;
      state.gyroPending = true;
      try {
        if (state.motion.needsPermission()) {
          await state.motion.requestPermission();
        } else {
          state.motion.enableDirect();
        }
        state.gyroOn = true;
        btn.setAttribute("aria-pressed", "true");
        btn.classList.add("is-on");
        btn.textContent = "Spatial on";
        setTimeout(() => {
          if (!state.motion.lastEventAt) btn.textContent = "No motion data";
        }, 2000);
      } catch (err) {
        if (silent) {
          // e.g. tap that ended a scroll isn't a valid gesture; try next tap
          document.addEventListener("touchend", firstTap, true);
          return;
        }
        btn.textContent = "Motion access denied";
        console.warn("gyro", err);
      } finally {
        state.gyroPending = false;
      }
    };
    // First tap anywhere (a real user gesture) asks for motion access,
    // so tilt works even without finding the button.
    const firstTap = (e) => {
      if (e.target === btn) return;
      document.removeEventListener("touchend", firstTap, true);
      enable(true);
    };
    document.addEventListener("touchend", firstTap, true);

    btn.addEventListener("click", async () => {
      if (!state.gyroOn) return enable();
      try {
        if (state.gyroOn) {
          state.motion.baseline.beta = null;
          state.motion.baseline.gamma = null;
          btn.textContent = "Recalibrated";
          btn.classList.add("is-on");
          setTimeout(() => {
            btn.textContent = "Spatial on";
          }, 900);
          return;
        }
        if (state.motion.needsPermission()) {
          await state.motion.requestPermission();
        } else {
          state.motion.enableDirect();
        }
        state.gyroOn = true;
        btn.setAttribute("aria-pressed", "true");
        btn.classList.add("is-on");
        btn.textContent = "Spatial on";
      } catch (err) {
        btn.textContent = "Unavailable";
        console.warn("gyro", err);
      }
    });
  }

  async function boot() {
    const manifestUrl = assetUrl("assets/manifest.json");
    const manifest = await fetch(manifestUrl).then((r) => {
      if (!r.ok) throw new Error("manifest missing");
      return r.json();
    });

    const base = assetUrl("./");
    const root = document.getElementById("case");
    // Hero first: Graphite lifestyle full-bleed with title
    const preferred = ["graphite-wrist", "azul-studio", "colonel-wrist", "giftbox-campaign"];
    const byId = Object.fromEntries(manifest.images.map((i) => [i.id, i]));
    const images = preferred.map((id) => byId[id]).filter(Boolean);

    state.motion = new MotionController();
    state.motion.onChange(syncTilt);
    setupGyroControl();

    for (const img of images) {
      const copy = COPY[img.id] || { eyebrow: img.id, title: img.id, body: "" };
      const section = document.createElement("section");
      section.className = "spatial" + (copy.hero ? " spatial--hero" : "");
      section.dataset.id = img.id;
      if (copy.hero) section.id = "top";
      section.innerHTML = `
        <canvas aria-hidden="true"></canvas>
        <div class="spatial-caption${copy.hero ? " spatial-caption--hero" : ""}">
          <span class="eyebrow">${copy.eyebrow}</span>
          <h2>${copy.title}</h2>
          <p>${copy.body}</p>
        </div>
      `;
      root.appendChild(section);

      const canvas = section.querySelector("canvas");
      const scene = new SpatialScene(canvas, img, { overscan: 1.12 });
      await scene.load(base);
      state.motion.bindMouse(section);
      state.scenes.push({ section, scene, id: img.id, hero: !!copy.hero });
    }

    setupObserver();
    if (state.scenes[0]) state.scenes[0].scene.start();

    window.__SPATIAL__ = {
      manifest,
      getScenes: () =>
        state.scenes.map((s) => ({
          id: s.id,
          tilt: s.scene.getTilt(),
          uniforms: s.scene.getUniforms(),
        })),
      setTilt: (x, y) => {
        for (const s of state.scenes) s.scene.setTiltImmediate(x, y);
      },
      getTilt: () => (state.scenes[0] ? state.scenes[0].scene.getTilt() : null),
      motion: state.motion,
      enableGyroForTest: async () => {
        if (state.motion.needsPermission()) {
          return state.motion.requestPermission();
        }
        state.motion.enableDirect();
        return "granted";
      },
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => boot().catch(console.error));
  } else {
    boot().catch(console.error);
  }
})();
