/*
 * CinematicLayer — a transparent, additive bokeh/particle field.
 * Warm orange + white glowing motes that drift on slow sine waves,
 * with gentle mouse-parallax camera movement. Built for a dreamy,
 * movie-intro atmosphere. Optimized: sprite points, single draw call,
 * capped DPR, proper disposal.
 */
(function () {
  function makeGlowTexture() {
    const s = 128;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0.0, 'rgba(255,255,255,1)');
    g.addColorStop(0.2, 'rgba(255,244,230,0.85)');
    g.addColorStop(0.5, 'rgba(255,210,160,0.35)');
    g.addColorStop(1.0, 'rgba(255,180,120,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    const tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    return tex;
  }

  window.CinematicLayer = function CinematicLayer(canvas, opts) {
    opts = opts || {};
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const COUNT = opts.count || (window.innerWidth < 700 ? 90 : 150);

    const renderer = new THREE.WebGLRenderer({
      canvas: canvas,
      alpha: true,
      antialias: false,
      powerPreference: 'high-performance',
    });
    renderer.setClearColor(0x000000, 0);
    const DPR = Math.min(window.devicePixelRatio || 1, 1.75);
    renderer.setPixelRatio(DPR);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.z = 26;

    const tex = makeGlowTexture();

    // Two palettes blended: warm orange practicals + cool white/blue highlights.
    const warm = new THREE.Color(0xff9b46);
    const ember = new THREE.Color(0xff7a2a);
    const cool = new THREE.Color(0xbcd2ff);
    const white = new THREE.Color(0xfff4e6);

    const positions = new Float32Array(COUNT * 3);
    const colors = new Float32Array(COUNT * 3);
    const sizes = new Float32Array(COUNT);
    const seeds = new Float32Array(COUNT * 3); // phase, speed, amp
    const base = new Float32Array(COUNT * 3);
    const warmFlag = new Uint8Array(COUNT);   // 1 = accent-tinted particle
    const warmMix = new Float32Array(COUNT);  // lerp amount toward darker accent

    for (let i = 0; i < COUNT; i++) {
      const x = (Math.random() - 0.5) * 60;
      const y = (Math.random() - 0.5) * 38;
      const z = (Math.random() - 0.5) * 34 - 4;
      base[i * 3] = x; base[i * 3 + 1] = y; base[i * 3 + 2] = z;
      positions[i * 3] = x; positions[i * 3 + 1] = y; positions[i * 3 + 2] = z;

      const r = Math.random();
      let col;
      if (r < 0.6) {
        const m = Math.random();
        warmFlag[i] = 1; warmMix[i] = m;
        col = warm.clone().lerp(ember, m);
      } else if (r < 0.82) col = white.clone();
      else col = cool.clone().lerp(white, Math.random() * 0.5);
      colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;

      // depth-based size: nearer particles much larger -> soft bokeh
      const depth = (z + 24) / 48; // 0..~1
      sizes[i] = (1.4 + Math.random() * 4.5) * (0.6 + depth * 1.6);

      seeds[i * 3] = Math.random() * Math.PI * 2;
      seeds[i * 3 + 1] = 0.12 + Math.random() * 0.4;
      seeds[i * 3 + 2] = 0.6 + Math.random() * 2.4;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTex: { value: tex },
        uDpr: { value: DPR },
        uOpacity: { value: 0.0 }, // faded in by GSAP from main
      },
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        varying vec3 vColor;
        uniform float uDpr;
        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uDpr * (260.0 / -mv.z);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform sampler2D uTex;
        uniform float uOpacity;
        varying vec3 vColor;
        void main() {
          float a = texture2D(uTex, gl_PointCoord).a;
          gl_FragColor = vec4(vColor, a * uOpacity);
        }
      `,
    });

    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    scene.add(points);

    // soft far haze plane glow handled in CSS; keep GL minimal.

    const mouse = { x: 0, y: 0 };
    const target = { x: 0, y: 0 };
    function onMove(e) {
      const t = e.touches ? e.touches[0] : e;
      target.x = (t.clientX / window.innerWidth - 0.5) * 2;
      target.y = (t.clientY / window.innerHeight - 0.5) * 2;
    }
    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: true });

    function resize() {
      const w = window.innerWidth;
      const h = window.innerHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    window.addEventListener('resize', resize);
    resize();

    const pos = geo.attributes.position.array;
    const clock = new THREE.Clock();
    let raf = null;
    let running = true;

    function frame() {
      if (!running) return;
      raf = requestAnimationFrame(frame);
      const t = clock.getElapsedTime();

      // slow sine-wave drift per particle
      const speedScale = reduced ? 0.25 : 1;
      for (let i = 0; i < COUNT; i++) {
        const ph = seeds[i * 3];
        const sp = seeds[i * 3 + 1] * speedScale;
        const amp = seeds[i * 3 + 2];
        pos[i * 3] = base[i * 3] + Math.sin(t * sp + ph) * amp;
        pos[i * 3 + 1] = base[i * 3 + 1] + Math.cos(t * sp * 0.8 + ph) * amp * 0.8;
        pos[i * 3 + 2] = base[i * 3 + 2] + Math.sin(t * sp * 0.6 + ph) * amp * 0.5;
      }
      geo.attributes.position.needsUpdate = true;

      // mouse parallax — ease camera
      target.x = reduced ? 0 : target.x;
      target.y = reduced ? 0 : target.y;
      mouse.x += (target.x - mouse.x) * 0.04;
      mouse.y += (target.y - mouse.y) * 0.04;
      camera.position.x = mouse.x * 3.2;
      camera.position.y = -mouse.y * 2.2;
      camera.lookAt(0, 0, 0);

      points.rotation.z = t * 0.008 * speedScale;

      renderer.render(scene, camera);
    }
    frame();

    const colAttr = geo.attributes.aColor;
    return {
      material: mat,
      setOpacity(v) { mat.uniforms.uOpacity.value = v; },
      // Re-tint the warm bokeh toward a new accent hue (keeps whites/cools).
      setAccent(hex) {
        const a = new THREE.Color(hex);
        const aDark = a.clone().multiplyScalar(0.55);
        const arr = colAttr.array;
        for (let i = 0; i < COUNT; i++) {
          if (!warmFlag[i]) continue;
          const c = a.clone().lerp(aDark, warmMix[i]);
          arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
        }
        colAttr.needsUpdate = true;
      },
      pause() { running = false; if (raf) cancelAnimationFrame(raf); },
      resume() { if (!running) { running = true; frame(); } },
      dispose() {
        running = false;
        if (raf) cancelAnimationFrame(raf);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('touchmove', onMove);
        window.removeEventListener('resize', resize);
        geo.dispose();
        mat.dispose();
        tex.dispose();
        renderer.dispose();
      },
    };
  };
})();
