(function () {
  const COPY = {
    "graphite-wrist": {
      eyebrow: "Carl’s Paracord",
      title: "Graphite, at the table.",
      body: "A quiet object in everyday light.",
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
          if (entry.isIntersecting && entry.intersectionRatio > 0.35) {
            rec.scene.start();
          } else {
            rec.scene.stop();
            // keep last frame visible
          }
        }
      },
      { threshold: [0, 0.35, 0.6] }
    );
    for (const s of state.scenes) io.observe(s.section);
  }

  function wireGyroButton(btn) {
    btn.addEventListener("click", async () => {
      try {
        if (state.gyroOn) {
          // Recalibrate
          state.motion.baseline.beta = null;
          state.motion.baseline.gamma = null;
          btn.textContent = "Recalibrated";
          setTimeout(() => {
            btn.textContent = "Spatial view on";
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
        btn.textContent = "Spatial view on";
      } catch (err) {
        btn.textContent = "Permission denied";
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
    const preferred = ["graphite-wrist", "azul-studio", "colonel-wrist", "giftbox-campaign"];
    const byId = Object.fromEntries(manifest.images.map((i) => [i.id, i]));
    const images = preferred.map((id) => byId[id]).filter(Boolean);

    state.motion = new MotionController();
    state.motion.onChange(syncTilt);

    for (const img of images) {
      const copy = COPY[img.id] || { eyebrow: img.id, title: img.id, body: "" };
      const section = document.createElement("section");
      section.className = "spatial";
      section.dataset.id = img.id;
      section.innerHTML = `
        <canvas aria-hidden="true"></canvas>
        <button type="button" class="gyro-control" aria-pressed="false">Enable spatial view</button>
        <div class="spatial-caption">
          <span class="eyebrow">${copy.eyebrow}</span>
          <h2>${copy.title}</h2>
          <p>${copy.body}</p>
        </div>
      `;
      root.appendChild(section);

      const canvas = section.querySelector("canvas");
      const scene = new SpatialScene(canvas, img);
      await scene.load(base);
      state.motion.bindMouse(section);
      wireGyroButton(section.querySelector(".gyro-control"));
      state.scenes.push({ section, scene, id: img.id });
    }

    setupObserver();
    // Start first visible
    if (state.scenes[0]) state.scenes[0].scene.start();

    // Debug hook for Playwright / verification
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
