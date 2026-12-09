import { useEffect, useRef } from 'react';
import * as THREE from 'three';

function gaussian(dx, dy, sx, sy) {
  return Math.exp(-((dx * dx) / (2 * sx * sx) + (dy * dy) / (2 * sy * sy)));
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function createGlowSpriteTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(220, 255, 235, 1)');
  grad.addColorStop(0.28, 'rgba(0, 255, 128, 0.85)');
  grad.addColorStop(0.65, 'rgba(0, 230, 100, 0.2)');
  grad.addColorStop(1, 'rgba(0, 230, 100, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Maps a unit sphere direction (nx, ny, nz) to sculpted human head coordinates.
 */
function sculptHeadPoint(nx, ny, nz) {
  let x = nx * 0.78;
  const y = ny * 1.04;
  let z = nz * 0.88;

  // Smooth natural jaw & chin taper (avoid sharp pinch)
  if (ny < 0) {
    const jawT = smoothstep(0.0, -0.94, ny);
    x *= 1 - 0.30 * Math.pow(jawT, 1.35);
    z *= 1 - 0.14 * Math.pow(jawT, 1.4);
  }

  // Slight temple flatten
  if (ny > 0.05 && ny < 0.65) {
    const templeT = smoothstep(0.55, 0.92, Math.abs(nx));
    x *= 1 - 0.05 * templeT;
  }

  if (nz > 0.02) {
    const frontMask = smoothstep(0.02, 0.32, nz);

    // Brow ridge
    const browL = gaussian(x + 0.22, y - 0.26, 0.17, 0.06);
    const browR = gaussian(x - 0.22, y - 0.26, 0.17, 0.06);
    z += frontMask * 0.055 * (browL + browR);

    // Eye sockets
    const socketL = gaussian(x + 0.24, y - 0.12, 0.13, 0.08);
    const socketR = gaussian(x - 0.24, y - 0.12, 0.13, 0.08);
    z -= frontMask * 0.09 * (socketL + socketR);

    // Nose bridge and projecting tip
    const noseBridge = gaussian(x, y - 0.04, 0.055, 0.17);
    const noseTip = gaussian(x, y + 0.11, 0.07, 0.065);
    z += frontMask * (0.12 * noseBridge + 0.16 * noseTip);

    // Cheekbones
    const cheekL = gaussian(x + 0.35, y + 0.05, 0.15, 0.11);
    const cheekR = gaussian(x - 0.35, y + 0.05, 0.15, 0.11);
    z += frontMask * 0.055 * (cheekL + cheekR);

    // Lips & chin
    const upperLip = gaussian(x, y + 0.31, 0.14, 0.035);
    const lowerLip = gaussian(x, y + 0.38, 0.125, 0.038);
    const chin = gaussian(x, y + 0.64, 0.17, 0.12);
    z += frontMask * (0.055 * upperLip + 0.05 * lowerLip + 0.07 * chin);
  }

  return { x, y, z };
}

/**
 * Projects a front-face (fx, fy) coordinate onto the sculpted head surface.
 */
function sampleFrontSurface(fx, fy, zBias = 0.022) {
  const ny = Math.max(-0.98, Math.min(0.98, fy / 1.04));
  const jawT = ny < 0 ? smoothstep(0.0, -0.94, ny) : 0;
  const xScale = 0.78 * (1 - 0.30 * Math.pow(jawT, 1.35));
  const nx = Math.max(-0.95, Math.min(0.95, fx / xScale));
  const nz = Math.sqrt(Math.max(0.04, 1 - nx * nx - ny * ny));
  const pt = sculptHeadPoint(nx, ny, nz);
  return new THREE.Vector3(pt.x, pt.y, pt.z + zBias);
}

function createSculptedHeadGeometry() {
  const geo = new THREE.SphereGeometry(1, 64, 48);
  const pos = geo.attributes.position;
  const count = pos.count;
  const basePositions = new Float32Array(count * 3);
  const jawWeights = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const nx = pos.getX(i);
    const ny = pos.getY(i);
    const nz = pos.getZ(i);

    const pt = sculptHeadPoint(nx, ny, nz);
    pos.setXYZ(i, pt.x, pt.y, pt.z);
    basePositions[i * 3] = pt.x;
    basePositions[i * 3 + 1] = pt.y;
    basePositions[i * 3 + 2] = pt.z;

    if (nz > 0.1 && pt.y < -0.34 && pt.y > -0.92) {
      const frontMask = smoothstep(0.1, 0.4, nz);
      const xMask = smoothstep(0.45, 0.05, Math.abs(pt.x));
      const yMask = smoothstep(-0.92, -0.45, pt.y);
      jawWeights[i] = frontMask * xMask * yMask;
    }
  }

  geo.computeVertexNormals();
  return { geo, basePositions, jawWeights };
}

function createTubeFromPoints(points, radius, material, radialSegments = 8) {
  const curve = new THREE.CatmullRomCurve3(points);
  const geo = new THREE.TubeGeometry(curve, Math.max(16, points.length * 4), radius, radialSegments, false);
  return new THREE.Mesh(geo, material);
}

function buildDynamicLipGeometry(points, radius = 0.011) {
  const curve = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(curve, 24, radius, 8, false);
}

export default function GlowingFace3D({ status = 'idle', getAudioLevels }) {
  const mountRef = useRef(null);
  const statusRef = useRef(status);
  const getAudioLevelsRef = useRef(getAudioLevels);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    getAudioLevelsRef.current = getAudioLevels;
  }, [getAudioLevels]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const disposables = [];
    const track = (item) => {
      disposables.push(item);
      return item;
    };

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 100);
    camera.position.set(0, -0.08, 4.55);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 1);
    container.appendChild(renderer.domElement);

    const ambient = new THREE.AmbientLight(0x043519, 1.4);
    scene.add(ambient);

    const keyLight = new THREE.PointLight(0x00ff7f, 2.8, 12);
    keyLight.position.set(0, 0.6, 3.5);
    scene.add(keyLight);

    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.16, 0);
    headGroup.scale.setScalar(0.94);
    scene.add(headGroup);

    // 1. Sculpted Head Mesh (subtle holographic base so facial features pop clearly)
    const { geo: headGeo, basePositions, jawWeights } = createSculptedHeadGeometry();
    track(headGeo);

    const solidMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x011006,
        emissive: 0x002410,
        emissiveIntensity: 0.7,
        roughness: 0.5,
        metalness: 0.2,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      })
    );
    headGroup.add(new THREE.Mesh(headGeo, solidMat));

    const wireMat = track(
      new THREE.MeshBasicMaterial({
        color: 0x00ff6a,
        wireframe: true,
        transparent: true,
        opacity: 0.15,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const wireMesh = new THREE.Mesh(headGeo, wireMat);
    wireMesh.scale.setScalar(1.003);
    headGroup.add(wireMesh);

    const spriteTex = track(createGlowSpriteTexture());
    const pointsMat = track(
      new THREE.PointsMaterial({
        color: 0x5effa8,
        size: 0.025,
        map: spriteTex,
        transparent: true,
        opacity: 0.3,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const headPoints = new THREE.Points(headGeo, pointsMat);
    headPoints.scale.setScalar(1.006);
    headGroup.add(headPoints);

    // Bright luminous green material for facial features
    const featureMat = track(
      new THREE.MeshBasicMaterial({
        color: 0x4dff9e,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
      })
    );
    const softFeatureMat = track(
      new THREE.MeshBasicMaterial({
        color: 0x00e676,
        transparent: true,
        opacity: 0.52,
        blending: THREE.AdditiveBlending,
      })
    );

    // 2. Eyebrows (Left & Right)
    const browGroup = new THREE.Group();
    headGroup.add(browGroup);
    [-1, 1].forEach((side) => {
      const pts = [
        sampleFrontSurface(side * 0.11, 0.27, 0.024),
        sampleFrontSurface(side * 0.20, 0.31, 0.026),
        sampleFrontSurface(side * 0.31, 0.30, 0.026),
        sampleFrontSurface(side * 0.40, 0.25, 0.024),
      ];
      const browMesh = createTubeFromPoints(pts, 0.012, featureMat);
      track(browMesh.geometry);
      browGroup.add(browMesh);
    });

    // 3. Eyes (Almond eyelids + glowing iris + pupil on surface)
    const createEye = (side) => {
      const cx = side * 0.245;
      const cy = 0.135;
      const center = sampleFrontSurface(cx, cy, 0.026);

      const eyeWrap = new THREE.Group();
      eyeWrap.position.copy(center);
      // Angle slightly to hug curvature of face
      eyeWrap.rotation.y = side * 0.22;

      // Almond eyelid contour (scales Y to blink!)
      const lidGroup = new THREE.Group();
      const upperPts = [
        new THREE.Vector3(-0.115, -0.005, 0),
        new THREE.Vector3(-0.055, 0.048, 0.016),
        new THREE.Vector3(0.0, 0.058, 0.02),
        new THREE.Vector3(0.055, 0.045, 0.016),
        new THREE.Vector3(0.11, -0.005, 0),
      ];
      const lowerPts = [
        new THREE.Vector3(-0.115, -0.005, 0),
        new THREE.Vector3(-0.05, -0.04, 0.014),
        new THREE.Vector3(0.0, -0.046, 0.018),
        new THREE.Vector3(0.05, -0.04, 0.014),
        new THREE.Vector3(0.11, -0.005, 0),
      ];
      const upperLid = createTubeFromPoints(upperPts, 0.009, featureMat);
      const lowerLid = createTubeFromPoints(lowerPts, 0.007, softFeatureMat);
      track(upperLid.geometry);
      track(lowerLid.geometry);
      lidGroup.add(upperLid, lowerLid);

      // Glowing iris + pupil
      const irisGeo = track(new THREE.RingGeometry(0.028, 0.052, 28));
      const irisMat = track(
        new THREE.MeshBasicMaterial({
          color: 0x00ff84,
          transparent: true,
          opacity: 0.96,
          blending: THREE.AdditiveBlending,
        })
      );
      const iris = new THREE.Mesh(irisGeo, irisMat);
      iris.position.z = 0.004;

      const pupilGeo = track(new THREE.CircleGeometry(0.022, 20));
      const pupilMat = track(
        new THREE.MeshBasicMaterial({
          color: 0xdcffee,
          transparent: true,
          opacity: 1,
          blending: THREE.AdditiveBlending,
        })
      );
      const pupil = new THREE.Mesh(pupilGeo, pupilMat);
      pupil.position.z = 0.008;

      const eyeGlowGeo = track(new THREE.CircleGeometry(0.095, 24));
      const eyeGlowMat = track(
        new THREE.MeshBasicMaterial({
          color: 0x00ff6a,
          transparent: true,
          opacity: 0.22,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      const eyeGlow = new THREE.Mesh(eyeGlowGeo, eyeGlowMat);
      eyeGlow.position.z = -0.005;

      lidGroup.add(eyeGlow, iris, pupil);
      eyeWrap.add(lidGroup);
      headGroup.add(eyeWrap);

      return { lidGroup, iris, pupil, eyeGlowMat };
    };

    const leftEye = createEye(-1);
    const rightEye = createEye(1);

    // 4. Nose (Bridge + tip + nostril wings)
    const noseBridgePts = [
      sampleFrontSurface(0, 0.21, 0.022),
      sampleFrontSurface(0, 0.09, 0.028),
      sampleFrontSurface(0, -0.03, 0.034),
      sampleFrontSurface(0, -0.11, 0.036),
      sampleFrontSurface(0, -0.155, 0.024),
    ];
    const noseBridge = createTubeFromPoints(noseBridgePts, 0.009, featureMat);
    track(noseBridge.geometry);
    headGroup.add(noseBridge);

    // Nose tip highlight & nostril wings
    [-1, 1].forEach((side) => {
      const wingPts = [
        sampleFrontSurface(side * 0.025, -0.145, 0.028),
        sampleFrontSurface(side * 0.075, -0.145, 0.026),
        sampleFrontSurface(side * 0.095, -0.115, 0.022),
        sampleFrontSurface(side * 0.07, -0.085, 0.022),
      ];
      const wing = createTubeFromPoints(wingPts, 0.0075, featureMat);
      track(wing.geometry);
      headGroup.add(wing);
    });

    // 5. Animated Mouth (Upper lip, Lower lip, + inner voice glow)
    const upperLipBase = [
      sampleFrontSurface(-0.185, -0.34, 0.026),
      sampleFrontSurface(-0.085, -0.31, 0.032),
      sampleFrontSurface(0, -0.323, 0.034),
      sampleFrontSurface(0.085, -0.31, 0.032),
      sampleFrontSurface(0.185, -0.34, 0.026),
    ];
    const lowerLipBase = [
      sampleFrontSurface(-0.185, -0.34, 0.026),
      sampleFrontSurface(-0.085, -0.378, 0.030),
      sampleFrontSurface(0, -0.388, 0.032),
      sampleFrontSurface(0.085, -0.378, 0.030),
      sampleFrontSurface(0.185, -0.34, 0.026),
    ];

    const upperLipMesh = new THREE.Mesh(
      buildDynamicLipGeometry(upperLipBase, 0.0095),
      featureMat
    );
    const lowerLipMesh = new THREE.Mesh(
      buildDynamicLipGeometry(lowerLipBase, 0.0105),
      featureMat
    );
    headGroup.add(upperLipMesh, lowerLipMesh);

    const mouthCenter = sampleFrontSurface(0, -0.35, 0.012);
    const mouthGlowGeo = track(new THREE.CircleGeometry(0.14, 24));
    mouthGlowGeo.scale(1.25, 0.45, 1);
    const mouthGlowMat = track(
      new THREE.MeshBasicMaterial({
        color: 0x39ff9c,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const mouthGlow = new THREE.Mesh(mouthGlowGeo, mouthGlowMat);
    mouthGlow.position.copy(mouthCenter);
    headGroup.add(mouthGlow);

    // 6. Ears (Left & Right 3D outer helix + inner ear curve)
    [-1, 1].forEach((side) => {
      const earGroup = new THREE.Group();
      earGroup.position.set(side * 0.77, -0.01, -0.02);
      earGroup.rotation.y = side * 0.32;

      const helixPts = [
        new THREE.Vector3(0, 0.14, 0.03),
        new THREE.Vector3(side * 0.075, 0.18, -0.02),
        new THREE.Vector3(side * 0.115, 0.06, -0.05),
        new THREE.Vector3(side * 0.095, -0.09, -0.04),
        new THREE.Vector3(side * 0.045, -0.17, 0.0),
        new THREE.Vector3(0, -0.13, 0.03),
      ];
      const helix = createTubeFromPoints(helixPts, 0.013, featureMat);
      track(helix.geometry);

      const innerEarPts = [
        new THREE.Vector3(side * 0.02, 0.09, 0.01),
        new THREE.Vector3(side * 0.065, 0.04, -0.02),
        new THREE.Vector3(side * 0.055, -0.06, -0.01),
        new THREE.Vector3(side * 0.02, -0.08, 0.015),
      ];
      const innerEar = createTubeFromPoints(innerEarPts, 0.0085, softFeatureMat);
      track(innerEar.geometry);

      earGroup.add(helix, innerEar);
      headGroup.add(earGroup);
    });

    // 7. Jawline & Cheekbone contour lines for unmistakable face framing
    const jawPts = [
      sampleFrontSurface(-0.62, -0.15, 0.016),
      sampleFrontSurface(-0.52, -0.46, 0.016),
      sampleFrontSurface(-0.28, -0.74, 0.016),
      sampleFrontSurface(0, -0.85, 0.018),
      sampleFrontSurface(0.28, -0.74, 0.016),
      sampleFrontSurface(0.52, -0.46, 0.016),
      sampleFrontSurface(0.62, -0.15, 0.016),
    ];
    const jawLine = createTubeFromPoints(jawPts, 0.0065, softFeatureMat);
    track(jawLine.geometry);
    headGroup.add(jawLine);

    // 8. Orbital Energy Rings behind head
    const ringGeo1 = track(new THREE.RingGeometry(1.32, 1.345, 96));
    const ringMat1 = track(
      new THREE.MeshBasicMaterial({
        color: 0x00ff6a,
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const outerRing1 = new THREE.Mesh(ringGeo1, ringMat1);
    outerRing1.position.set(0, 0.16, -0.45);
    scene.add(outerRing1);

    const ringGeo2 = track(new THREE.RingGeometry(1.48, 1.496, 96));
    const ringMat2 = track(
      new THREE.MeshBasicMaterial({
        color: 0x00e676,
        transparent: true,
        opacity: 0.11,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    const outerRing2 = new THREE.Mesh(ringGeo2, ringMat2);
    outerRing2.position.set(0, 0.16, -0.6);
    scene.add(outerRing2);

    // Pointer tracking
    let targetMouseX = 0;
    let targetMouseY = 0;
    const onPointerMove = (e) => {
      const rect = container.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
      targetMouseX = Math.max(-1, Math.min(1, nx));
      targetMouseY = Math.max(-1, Math.min(1, ny));
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    // Reusable point arrays for lip updates
    const curUpperPts = upperLipBase.map((p) => p.clone());
    const curLowerPts = lowerLipBase.map((p) => p.clone());

    let rafId = 0;
    let smoothMouth = 0;
    let smoothInput = 0;
    let nextBlinkAt = performance.now() + 2400;
    let blinkProgress = -1;
    const clock = new THREE.Clock();

    const animate = () => {
      rafId = requestAnimationFrame(animate);

      const elapsed = clock.getElapsedTime();
      const now = performance.now();
      const curStatus = statusRef.current;
      const levels = getAudioLevelsRef.current?.() || { input: 0, output: 0 };

      const isSpeaking = curStatus === 'speaking';
      const isListening = curStatus === 'listening';
      const isConnecting = curStatus === 'connecting';

      const targetOutput = isSpeaking
        ? Math.max(levels.output, 0.16 + 0.12 * Math.sin(elapsed * 15))
        : 0;
      smoothMouth += (targetOutput - smoothMouth) * 0.3;
      smoothInput += ((isListening ? levels.input : 0) - smoothInput) * 0.2;

      // Deform jaw mesh softly with mouth opening
      const posAttr = headGeo.attributes.position;
      const jawDrop = smoothMouth * 0.085;
      for (let i = 0; i < posAttr.count; i++) {
        const jw = jawWeights[i];
        if (jw > 0) {
          posAttr.setY(i, basePositions[i * 3 + 1] - jw * jawDrop);
        }
      }
      posAttr.needsUpdate = true;

      // Animate upper & lower lip tubes when speaking
      if (smoothMouth > 0.005 || upperLipMesh.userData.wasOpen) {
        const openAmt = smoothMouth * 0.11;
        for (let i = 0; i < curUpperPts.length; i++) {
          const centerWeight = i === 2 ? 1 : i === 1 || i === 3 ? 0.72 : 0.1;
          curUpperPts[i].set(
            upperLipBase[i].x,
            upperLipBase[i].y + openAmt * 0.25 * centerWeight,
            upperLipBase[i].z
          );
          curLowerPts[i].set(
            lowerLipBase[i].x,
            lowerLipBase[i].y - openAmt * centerWeight,
            lowerLipBase[i].z - openAmt * 0.18 * centerWeight
          );
        }
        upperLipMesh.geometry.dispose();
        lowerLipMesh.geometry.dispose();
        upperLipMesh.geometry = buildDynamicLipGeometry(curUpperPts, 0.0095);
        lowerLipMesh.geometry = buildDynamicLipGeometry(curLowerPts, 0.0105);
        upperLipMesh.userData.wasOpen = smoothMouth > 0.005;
      }

      // Inner mouth voice glow
      mouthGlowMat.opacity = Math.min(0.7, smoothMouth * 0.9);
      mouthGlow.scale.y = 0.35 + smoothMouth * 1.6;

      // Expressive brow lift when listening/speaking
      browGroup.position.y = (isListening ? 0.014 : 0) + smoothMouth * 0.012;

      // Natural blinking
      if (now >= nextBlinkAt && blinkProgress < 0) {
        blinkProgress = 0;
      }
      let eyeScaleY = 1;
      if (blinkProgress >= 0) {
        blinkProgress += 0.16;
        if (blinkProgress >= Math.PI) {
          blinkProgress = -1;
          nextBlinkAt = now + 2600 + Math.random() * 2800;
        } else {
          eyeScaleY = Math.max(0.06, 1 - Math.sin(blinkProgress));
        }
      }
      leftEye.lidGroup.scale.y = eyeScaleY;
      rightEye.lidGroup.scale.y = eyeScaleY;

      // Subtle eye pupil gaze following mouse
      const gazeX = targetMouseX * 0.022;
      const gazeY = -targetMouseY * 0.012;
      leftEye.iris.position.x = gazeX;
      leftEye.iris.position.y = gazeY;
      leftEye.pupil.position.x = gazeX * 1.15;
      leftEye.pupil.position.y = gazeY * 1.15;
      rightEye.iris.position.x = gazeX;
      rightEye.iris.position.y = gazeY;
      rightEye.pupil.position.x = gazeX * 1.15;
      rightEye.pupil.position.y = gazeY * 1.15;

      const activeBoost = isSpeaking ? 0.32 : isListening ? 0.18 + smoothInput * 0.3 : 0;
      leftEye.eyeGlowMat.opacity = 0.22 + activeBoost;
      rightEye.eyeGlowMat.opacity = 0.22 + activeBoost;

      // Smooth 3D head motion
      const swayY = Math.sin(elapsed * 0.65) * 0.07 + targetMouseX * 0.2;
      const swayX = Math.cos(elapsed * 0.5) * 0.03 + targetMouseY * 0.1;
      headGroup.rotation.y += (swayY - headGroup.rotation.y) * 0.05;
      headGroup.rotation.x += (swayX - headGroup.rotation.x) * 0.05;
      headGroup.position.y = 0.16 + Math.sin(elapsed * 1.15) * 0.022;

      const pulse = 0.5 + 0.5 * Math.sin(elapsed * (isConnecting ? 5 : 2));
      wireMat.opacity = 0.14 + activeBoost * 0.18 + (isConnecting ? pulse * 0.1 : 0);
      pointsMat.opacity = 0.28 + activeBoost * 0.25;
      keyLight.intensity = 2.6 + activeBoost * 2.0;

      const ringScale1 = 1 + smoothInput * 0.12 + smoothMouth * 0.1 + pulse * 0.015;
      const ringScale2 = 1 + smoothInput * 0.18 + smoothMouth * 0.15;
      outerRing1.scale.setScalar(ringScale1);
      outerRing2.scale.setScalar(ringScale2);
      ringMat1.opacity = (isListening || isSpeaking ? 0.32 : 0.16) + smoothInput * 0.2 + smoothMouth * 0.2;
      ringMat2.opacity = (isListening || isSpeaking ? 0.2 : 0.09) + smoothInput * 0.15 + smoothMouth * 0.16;

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('resize', onResize);

      upperLipMesh.geometry.dispose();
      lowerLipMesh.geometry.dispose();
      disposables.forEach((d) => d.dispose?.());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return <div ref={mountRef} className="face-stage__canvas" aria-hidden="true" />;
}
