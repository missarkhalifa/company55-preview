/**
 * Device orientation (iOS permission + Android) and desktop mouse / touch drag.
 */
(function (global) {
  const DEAD = 0.018;
  const CLAMP = 0.85;

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function applyDead(v) {
    return Math.abs(v) < DEAD ? 0 : v;
  }

  class MotionController {
    constructor() {
      this.enabled = false;
      this.mode = "idle"; // idle | gyro | mouse | drag
      this.baseline = { beta: null, gamma: null };
      this.listeners = new Set();
      this._onOrient = this._onOrient.bind(this);
      this._boundSections = [];
    }

    onChange(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    _emit(x, y, source) {
      const nx = applyDead(clamp(x, -CLAMP, CLAMP));
      const ny = applyDead(clamp(y, -CLAMP, CLAMP));
      for (const fn of this.listeners) fn(nx, ny, source);
    }

    calibrate(beta, gamma) {
      this.baseline.beta = beta;
      this.baseline.gamma = gamma;
    }

    _onOrient(e) {
      if (!this.enabled) return;
      if (e.beta == null || e.gamma == null) return;
      this.lastEventAt = Date.now();
      if (this.baseline.beta == null) this.calibrate(e.beta, e.gamma);
      // beta: front-back (-180..180), gamma: left-right (-90..90)
      const dBeta = (e.beta - this.baseline.beta) / 28;
      const dGamma = (e.gamma - this.baseline.gamma) / 22;
      this.mode = "gyro";
      // x = horizontal tilt, y = vertical tilt (shader space)
      this._emit(dGamma, -dBeta, "gyro");
    }

    async requestPermission() {
      const DOE = window.DeviceOrientationEvent;
      if (DOE && typeof DOE.requestPermission === "function") {
        const state = await DOE.requestPermission();
        if (state !== "granted") throw new Error("permission-denied");
      }
      // Some WebKits also gate DeviceMotionEvent
      const DME = window.DeviceMotionEvent;
      if (DME && typeof DME.requestPermission === "function") {
        try {
          await DME.requestPermission();
        } catch (_) {
          /* optional */
        }
      }
      this.enabled = true;
      this.baseline.beta = null;
      this.baseline.gamma = null;
      window.addEventListener("deviceorientation", this._onOrient, true);
      this.mode = "gyro";
      return "granted";
    }

    needsPermission() {
      return (
        typeof window.DeviceOrientationEvent !== "undefined" &&
        typeof window.DeviceOrientationEvent.requestPermission === "function"
      );
    }

    enableDirect() {
      if (this.enabled) return;
      this.enabled = true;
      this.baseline.beta = null;
      this.baseline.gamma = null;
      window.addEventListener("deviceorientation", this._onOrient, true);
    }

    bindMouse(el) {
      el.addEventListener(
        "pointermove",
        (e) => {
          if (e.pointerType === "touch") return; // touch = scroll; phones use tilt
          if (this.mode === "gyro" && this.enabled) return;
          const r = el.getBoundingClientRect();
          const x = ((e.clientX - r.left) / r.width) * 2 - 1;
          const y = ((e.clientY - r.top) / r.height) * 2 - 1;
          this.mode = e.pointerType === "touch" ? "drag" : "mouse";
          this._emit(x * 0.55, -y * 0.45, this.mode);
        },
        { passive: true }
      );
    }

    /** Test helper: inject orientation as if from the sensor. */
    debugOrient(beta, gamma) {
      this._onOrient({ beta, gamma });
    }
  }

  global.MotionController = MotionController;
})(window);
