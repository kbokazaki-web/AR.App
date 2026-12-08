// Turns the phone's motion sensors into a camera that knows where north is.
//
// World axes used by the viewer: -Z = north, +X = east, +Y = up (metres).
//  - Android Chrome: 'deviceorientationabsolute' is already measured from north.
//  - iPhone Safari: 'deviceorientation' is relative, so we line it up with webkitCompassHeading,
//    averaging over a couple of seconds (same idea as the Android compass in the Unreal app).
import * as THREE from 'three';

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Q_SCREEN_TO_CAMERA = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2); // -90° around X
const DEG = Math.PI / 180;

const euler = new THREE.Euler();
const qTmp = new THREE.Quaternion();
const qYaw = new THREE.Quaternion();
const forward = new THREE.Vector3();

/** Standard device-orientation -> camera quaternion (as in three.js' old DeviceOrientationControls). */
function deviceQuaternion(target, alpha, beta, gamma, screenAngle) {
  euler.set(beta * DEG, alpha * DEG, -gamma * DEG, 'YXZ');
  target.setFromEuler(euler);
  target.multiply(Q_SCREEN_TO_CAMERA);
  target.multiply(qTmp.setFromAxisAngle(Z_AXIS, -screenAngle * DEG));
  return target;
}

/** Compass heading (0 = north, clockwise) of the direction a quaternion looks, plus how level it is. */
export function headingOf(quaternion) {
  forward.set(0, 0, -1).applyQuaternion(quaternion);
  const heading = (Math.atan2(forward.x, -forward.z) / DEG + 360) % 360;
  return { heading, verticalness: Math.abs(forward.y) };
}

export class OrientationCamera {
  constructor(camera, { compassOffsetDeg = 0, samplesNeeded = 12 } = {}) {
    this.camera = camera;
    this.compassOffsetDeg = compassOffsetDeg;
    this.samplesNeeded = samplesNeeded;

    this.reading = null;            // { alpha, beta, gamma }
    this.northAligned = false;      // true when the browser already gives north-referenced alpha
    this.compassHeading = null;     // iPhone: webkitCompassHeading
    this.compassAccuracy = null;
    this.sumSin = 0;
    this.sumCos = 0;
    this.samples = 0;
    this.deviceQ = new THREE.Quaternion();

    this.onAbsolute = (e) => {
      if (e.alpha == null) return;
      this.northAligned = true;
      this.reading = { alpha: e.alpha, beta: e.beta, gamma: e.gamma };
    };
    this.onRelative = (e) => {
      if (this.northAligned || e.alpha == null) return;
      if (e.absolute === true) {
        // Some browsers mark the plain event as north-referenced.
        this.northAligned = true;
      }
      this.reading = { alpha: e.alpha, beta: e.beta, gamma: e.gamma };
      if (typeof e.webkitCompassHeading === 'number' && e.webkitCompassHeading >= 0) {
        this.compassHeading = e.webkitCompassHeading;
        this.compassAccuracy = e.webkitCompassAccuracy;
      }
    };
  }

  static needsPermission() {
    return typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function';
  }

  /** iPhone only: must be called from a tap. */
  static async requestPermission() {
    if (!OrientationCamera.needsPermission()) return;
    const result = await DeviceOrientationEvent.requestPermission();
    if (result !== 'granted') throw new Error('Motion & orientation access was not allowed.');
  }

  start() {
    if ('ondeviceorientationabsolute' in window) {
      window.addEventListener('deviceorientationabsolute', this.onAbsolute);
    }
    window.addEventListener('deviceorientation', this.onRelative);
  }

  stop() {
    window.removeEventListener('deviceorientationabsolute', this.onAbsolute);
    window.removeEventListener('deviceorientation', this.onRelative);
  }

  hasSensors() { return this.reading !== null; }

  /** True once we know where north is. */
  isReady() {
    return this.reading !== null && (this.northAligned || this.samples >= this.samplesNeeded);
  }

  calibrationProgress() {
    if (this.northAligned) return 1;
    return Math.min(1, this.samples / this.samplesNeeded);
  }

  /** Call every frame. Updates camera.quaternion. */
  update() {
    if (!this.reading) return;
    const screenAngle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    const { alpha, beta, gamma } = this.reading;
    deviceQuaternion(this.deviceQ, alpha, beta, gamma, screenAngle);

    let yawDeg;
    if (this.northAligned) {
      yawDeg = -this.compassOffsetDeg;
    } else {
      if (this.compassHeading !== null) {
        const { heading, verticalness } = headingOf(this.deviceQ);
        // Only learn from readings while the phone is held roughly upright (as when looking through it).
        if (verticalness < 0.6) {
          const sample = (heading - (this.compassHeading + this.compassOffsetDeg)) * DEG;
          // Slowly-forgetting average, so drift in the motion sensors keeps getting corrected.
          this.sumSin = this.sumSin * 0.97 + Math.sin(sample);
          this.sumCos = this.sumCos * 0.97 + Math.cos(sample);
          this.samples++;
        }
      }
      yawDeg = Math.atan2(this.sumSin, this.sumCos) / DEG;
    }

    // Rotating the whole view about "up" by yaw lines the sensor world up with north.
    qYaw.setFromAxisAngle(Y_AXIS, yawDeg * DEG);
    this.camera.quaternion.copy(qYaw).multiply(this.deviceQ);
  }

  /** Compass heading the camera is looking toward. */
  heading() {
    return headingOf(this.camera.quaternion).heading;
  }
}
