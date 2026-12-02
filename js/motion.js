/**
 * TELEMETRY // 44 — Editorial Choreography & 2D Physics Engine
 * Syncs Lenis smooth scroll with GSAP ScrollTrigger across Acts I–V,
 * drives Matter.js rigid-body telemetry pills in Act VI, and refreshes triggers
 * cleanly after every async API render.
 */

export class EditorialMotionController {
  constructor() {
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.lenis = null;
    this.briefTrigger = null;
    this.stintTrigger = null;
    this.physics = null;
    this.lastSpecItems = [];

    this._initLenisAndGsap();
    this._initWorkbenchEntrance();
    this._initActOneHeroParallax();
    this._initActThreeWatermark();
    this._initActFourFanCards();
    this._initActSixPhysicsSandbox();
  }

  _initWorkbenchEntrance() {
    const gsap = window.gsap;
    if (!gsap || this.reducedMotion) return;
    const deckCells = document.querySelectorAll('.pitwall-deck .deck-cell');
    const channels = document.querySelectorAll('#qualifying-canvas-stack .channel-card, .track-card');
    if (deckCells.length) {
      gsap.fromTo(
        deckCells,
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.5, stagger: 0.07, ease: 'power2.out' }
      );
    }
    if (channels.length) {
      gsap.fromTo(
        channels,
        { opacity: 0, y: 18 },
        { opacity: 1, y: 0, duration: 0.55, stagger: 0.05, delay: 0.12, ease: 'power2.out' }
      );
    }
  }

  _initLenisAndGsap() {
    const gsap = window.gsap;
    const ScrollTrigger = window.ScrollTrigger;
    if (gsap && ScrollTrigger) {
      gsap.registerPlugin(ScrollTrigger);
    }

    if (!this.reducedMotion && typeof window.Lenis === 'function') {
      this.lenis = new window.Lenis({
        lerp: 0.11,
        smoothWheel: true,
        wheelMultiplier: 0.95
      });

      if (ScrollTrigger) {
        this.lenis.on('scroll', ScrollTrigger.update);
      }

      if (gsap) {
        gsap.ticker.add((time) => {
          this.lenis.raf(time * 1000);
        });
        gsap.ticker.lagSmoothing(0);
      }
    }

    // Smooth anchor navigation
    document.querySelectorAll('a[href^="#"]').forEach((link) => {
      link.addEventListener('click', (e) => {
        const targetId = link.getAttribute('href');
        if (!targetId || targetId === '#') return;
        const targetEl = document.querySelector(targetId);
        if (!targetEl) return;
        e.preventDefault();
        if (this.lenis) {
          this.lenis.scrollTo(targetEl, { offset: -44 });
        } else {
          targetEl.scrollIntoView({ behavior: this.reducedMotion ? 'auto' : 'smooth' });
        }
      });
    });
  }

  /**
   * Act I — Mouse-driven 3D parallax depth on the suspended circuit silhouette.
   */
  _initActOneHeroParallax() {
    const gsap = window.gsap;
    const stage = document.getElementById('hero-circuit-stage');
    const tilt = document.getElementById('hero-circuit-tilt');
    if (!gsap || !stage || !tilt || this.reducedMotion) return;

    const rotX = gsap.quickTo(tilt, 'rotationX', { duration: 0.55, ease: 'power3.out' });
    const rotY = gsap.quickTo(tilt, 'rotationY', { duration: 0.55, ease: 'power3.out' });
    const moveX = gsap.quickTo(tilt, 'x', { duration: 0.55, ease: 'power3.out' });
    const moveY = gsap.quickTo(tilt, 'y', { duration: 0.55, ease: 'power3.out' });

    stage.addEventListener(
      'pointermove',
      (e) => {
        const rect = stage.getBoundingClientRect();
        const nx = (e.clientX - rect.left) / rect.width - 0.5;
        const ny = (e.clientY - rect.top) / rect.height - 0.5;
        rotY(nx * 14);
        rotX(-ny * 12);
        moveX(nx * 18);
        moveY(ny * 12);
      },
      { passive: true }
    );

    stage.addEventListener('pointerleave', () => {
      rotX(0);
      rotY(0);
      moveX(0);
      moveY(0);
    });
  }

  animateCircuitPathDraw() {
    const gsap = window.gsap;
    const path = document.getElementById('hero-circuit-path');
    if (!gsap || !path || this.reducedMotion) return;
    try {
      const length = path.getTotalLength();
      gsap.killTweensOf(path);
      gsap.fromTo(
        path,
        { strokeDasharray: length, strokeDashoffset: length },
        { strokeDashoffset: 0, duration: 1.15, ease: 'power2.out', clearProps: 'strokeDasharray,strokeDashoffset' }
      );
    } catch {
      // Ignore if SVG not yet laid out
    }
  }

  /**
   * Act II — Dynamic Word-by-Word Scroll Reveal Brief.
   * @param {Array<{text: string, highlight?: boolean}>} tokens
   */
  updateEngineeringBrief(tokens) {
    const container = document.getElementById('engineering-brief-text');
    if (!container) return;

    container.classList.remove('is-loading');
    container.innerHTML = '';

    const frag = document.createDocumentFragment();
    for (const seg of tokens) {
      if (seg.highlight) {
        const span = document.createElement('span');
        span.className = 'brief-word is-highlight tabular';
        span.textContent = seg.text;
        frag.appendChild(span);
        frag.appendChild(document.createTextNode(' '));
      } else {
        const words = String(seg.text).trim().split(/\s+/).filter(Boolean);
        for (const w of words) {
          const span = document.createElement('span');
          span.className = 'brief-word';
          span.textContent = w;
          frag.appendChild(span);
          frag.appendChild(document.createTextNode(' '));
        }
      }
    }
    container.appendChild(frag);

    const gsap = window.gsap;
    const ScrollTrigger = window.ScrollTrigger;
    const wordEls = container.querySelectorAll('.brief-word');

    if (this.briefTrigger) {
      this.briefTrigger.kill();
      this.briefTrigger = null;
    }

    if (!gsap || !ScrollTrigger || this.reducedMotion || !wordEls.length) {
      wordEls.forEach((el) => {
        el.style.opacity = '1';
        el.style.transform = 'none';
      });
      return;
    }

    const tween = gsap.fromTo(
      wordEls,
      { opacity: 0.18, y: 5 },
      {
        opacity: 1,
        y: 0,
        stagger: 0.03,
        ease: 'none',
        scrollTrigger: {
          trigger: '#act-2-brief',
          start: 'top 82%',
          end: 'bottom 58%',
          scrub: 0.45
        }
      }
    );
    this.briefTrigger = tween.scrollTrigger;
  }

  /**
   * Act III — Giant Low-Opacity Background Watermark Vertical Parallax.
   */
  _initActThreeWatermark() {
    const gsap = window.gsap;
    const ScrollTrigger = window.ScrollTrigger;
    const wm = document.getElementById('telemetry-watermark');
    if (!gsap || !ScrollTrigger || !wm || this.reducedMotion) return;

    gsap.fromTo(
      wm,
      { yPercent: -18 },
      {
        yPercent: 55,
        ease: 'none',
        scrollTrigger: {
          trigger: '#act-3-telemetry',
          start: 'top bottom',
          end: 'bottom top',
          scrub: true
        }
      }
    );
  }

  /**
   * Act IV — Staggered Editorial Fan Cards.
   */
  _initActFourFanCards() {
    const gsap = window.gsap;
    const ScrollTrigger = window.ScrollTrigger;
    const cards = document.querySelectorAll('#dossier-fan-grid .dossier-card');
    if (!gsap || !ScrollTrigger || !cards.length || this.reducedMotion) return;

    const fanAngles = [-2.4, -0.9, 0.9, 2.4];
    gsap.fromTo(
      cards,
      {
        opacity: 0,
        y: 44,
        rotation: (i) => fanAngles[i % fanAngles.length]
      },
      {
        opacity: 1,
        y: 0,
        rotation: 0,
        duration: 0.75,
        stagger: 0.1,
        ease: 'power3.out',
        scrollTrigger: {
          trigger: '#act-4-dossier',
          start: 'top 78%',
          once: true
        }
      }
    );
  }

  /**
   * Act V — Horizontal Scroll Showcase (Stint & Degradation Strip).
   * Re-computes horizontal travel whenever session stints change.
   */
  rebuildHorizontalStintScroll() {
    const gsap = window.gsap;
    const ScrollTrigger = window.ScrollTrigger;
    const section = document.getElementById('act-5-stints');
    const viewport = document.getElementById('stints-viewport');
    const track = document.getElementById('stints-horizontal-track');

    if (this.stintTrigger) {
      this.stintTrigger.kill();
      this.stintTrigger = null;
    }
    if (track) {
      track.style.transform = 'translate3d(0, 0, 0)';
    }

    if (!gsap || !ScrollTrigger || !section || !viewport || !track || this.reducedMotion) return;
    if (window.innerWidth <= 680) return; // Native touch scroll on compact mobile viewports

    const getDistance = () => Math.max(0, track.scrollWidth - viewport.clientWidth);
    if (getDistance() <= 24) return;

    const tween = gsap.to(track, {
      x: () => -getDistance(),
      ease: 'none',
      scrollTrigger: {
        trigger: section,
        start: 'top 8%',
        end: () => `+=${getDistance()}`,
        pin: true,
        scrub: 0.65,
        invalidateOnRefresh: true
      }
    });

    this.stintTrigger = tween.scrollTrigger;
  }

  /**
   * Act VI — Matter.js 2D Physics Sandbox for Live Session Telemetry Pills.
   * Uses GPU-composited DOM pills synced to rigid-body physics, paused when off-screen.
   */
  _initActSixPhysicsSandbox() {
    const Matter = window.Matter;
    const stage = document.getElementById('physics-sandbox-container');
    if (!Matter || !stage) return;

    const { Engine, World, Bodies, Mouse, MouseConstraint, Composite } = Matter;
    const engine = Engine.create({
      gravity: { x: 0, y: 1.05 }
    });

    const mouse = Mouse.create(stage);
    // Prevent Matter.js from hijacking wheel events so Lenis page scroll never stutters
    if (mouse.mousewheel) {
      mouse.element.removeEventListener('mousewheel', mouse.mousewheel);
      mouse.element.removeEventListener('DOMMouseScroll', mouse.mousewheel);
      mouse.element.removeEventListener('wheel', mouse.mousewheel);
    }

    const mouseConstraint = MouseConstraint.create(engine, {
      mouse,
      constraint: {
        stiffness: 0.22,
        render: { visible: false }
      }
    });
    World.add(engine.world, mouseConstraint);

    this.physics = {
      Matter,
      engine,
      stage,
      walls: [],
      items: [],
      isVisible: false,
      rafId: null
    };

    const rebuildWalls = () => {
      const rect = stage.getBoundingClientRect();
      const w = Math.max(300, rect.width);
      const h = Math.max(260, rect.height);
      const t = 60;
      if (this.physics.walls.length) {
        Composite.remove(engine.world, this.physics.walls);
      }
      this.physics.walls = [
        Bodies.rectangle(w / 2, h + t / 2, w + t * 2, t, { isStatic: true }),
        Bodies.rectangle(w / 2, -420, w + t * 2, t, { isStatic: true }),
        Bodies.rectangle(-t / 2, h / 2 - 150, t, h + 500, { isStatic: true }),
        Bodies.rectangle(w + t / 2, h / 2 - 150, t, h + 500, { isStatic: true })
      ];
      World.add(engine.world, this.physics.walls);
    };

    rebuildWalls();

    const ro = new ResizeObserver(() => rebuildWalls());
    ro.observe(stage);

    const stepLoop = () => {
      if (!this.physics.isVisible) {
        this.physics.rafId = null;
        return;
      }
      Engine.update(engine, 1000 / 60);
      for (const item of this.physics.items) {
        const { x, y } = item.body.position;
        const angle = item.body.angle;
        item.el.style.transform = `translate3d(${(x - item.w / 2).toFixed(1)}px, ${(y - item.h / 2).toFixed(1)}px, 0) rotate(${angle.toFixed(3)}rad)`;
      }
      this.physics.rafId = requestAnimationFrame(stepLoop);
    };

    // Pause off-screen physics loop (ui-skills fixing-motion-performance rule)
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting);
        this.physics.isVisible = visible;
        if (visible && !this.physics.rafId) {
          this.physics.rafId = requestAnimationFrame(stepLoop);
        }
      },
      { threshold: 0.05 }
    );
    io.observe(stage);

    const resetBtn = document.getElementById('btn-reset-physics');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (this.lastSpecItems.length) {
          this.spawnPhysicsSpecs(this.lastSpecItems);
        }
      });
    }
  }

  /**
   * Populate Act VI sandbox with live session spec pills.
   * @param {Array<{label: string, variant?: 'amber'|'charcoal'|'slate'|'cream'}>} specs
   */
  spawnPhysicsSpecs(specs) {
    this.lastSpecItems = specs;
    if (!this.physics) return;
    const { Matter, engine, stage, items } = this.physics;
    const { World, Bodies, Composite } = Matter;

    // Clear prior dynamic bodies & DOM nodes
    for (const old of items) {
      Composite.remove(engine.world, old.body);
      old.el.remove();
    }
    items.length = 0;

    const stageRect = stage.getBoundingClientRect();
    const stageW = Math.max(320, stageRect.width);

    // Phase 1: Batch DOM writes to mount elements
    const createdEls = specs.map((spec) => {
      const el = document.createElement('div');
      const variantClass = spec.variant ? ` physics-pill--${spec.variant}` : '';
      el.className = `physics-pill tabular${variantClass}`;
      el.textContent = spec.label;
      stage.appendChild(el);
      return { el, spec };
    });

    // Phase 2: Batch DOM reads once (no interleaved read/write layout thrash)
    const measured = createdEls.map(({ el }, idx) => {
      const r = el.getBoundingClientRect();
      return {
        el,
        w: Math.max(120, Math.ceil(r.width)),
        h: Math.max(42, Math.ceil(r.height)),
        idx
      };
    });

    // Phase 3: Create rigid bodies and position initially
    for (const m of measured) {
      const spreadX = 80 + ((m.idx * 137) % Math.max(140, stageW - 160));
      const dropY = -30 - m.idx * 38;
      const body = Bodies.rectangle(spreadX, dropY, m.w, m.h, {
        chamfer: { radius: 2 },
        restitution: 0.42,
        friction: 0.2,
        frictionAir: 0.014,
        angle: ((m.idx % 5) - 2) * 0.08
      });
      World.add(engine.world, body);
      items.push({ el: m.el, body, w: m.w, h: m.h });
    }

    // Run one immediate step if offscreen so static positions are valid
    Matter.Engine.update(engine, 16);
    for (const item of items) {
      const { x, y } = item.body.position;
      item.el.style.transform = `translate3d(${(x - item.w / 2).toFixed(1)}px, ${(y - item.h / 2).toFixed(1)}px, 0) rotate(${item.body.angle.toFixed(3)}rad)`;
    }
  }

  /**
   * CRITICAL: Refresh GSAP ScrollTrigger geometry after async API DOM updates.
   */
  refreshAll() {
    requestAnimationFrame(() => {
      this.rebuildHorizontalStintScroll();
      if (window.ScrollTrigger) {
        window.ScrollTrigger.refresh();
      }
      if (this.lenis) {
        this.lenis.resize();
      }
    });
  }
}
