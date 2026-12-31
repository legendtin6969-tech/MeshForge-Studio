import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Box, Download, Grid3X3, Loader2, Lock, RotateCcw, RotateCw, Sparkles } from 'lucide-react';
import { I18N, type Lang } from '../i18n';
import { formatBytes, type MeshStats } from '../api';
import type { ThemeMode } from '../theme';

declare global {
  interface Window {
    __MF_PERF__?: {
      glbUrl?: string;
      glbBytes?: number;
      downloadMs?: number;
      decodeMs?: number;
      firstRenderMs?: number;
      tris?: number;
    };
  }
}

interface Viewer3DProps {
  lang: Lang;
  theme?: ThemeMode;
  glbUrl: string | null;
  posterUrl?: string;
  mode: 'clay' | 'pbr';
  canTogglePbr: boolean;
  isLocked: boolean;
  isSample: boolean;
  meshStats: MeshStats | null;
  fileSize: number | null;
  onModeChange: (mode: 'clay' | 'pbr') => void;
  onPrimaryAction: () => void;
  primaryBusy?: boolean;
  overlay?: React.ReactNode;
}

async function fetchWithProgress(
  url: string,
  onProgress: (pct: number) => void,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const maxAttempts = 2;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, { credentials: 'include', signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('Content-Length') || 0);
      if (!res.body) {
        const ab = await res.arrayBuffer();
        onProgress(100);
        return ab;
      }
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        if (total > 0) {
          onProgress(Math.min(99, Math.round((received / total) * 100)));
        } else {
          onProgress(Math.min(92, Math.round((received / 750000) * 90)));
        }
      }
      const merged = new Uint8Array(received);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      onProgress(100);
      return merged.buffer;
    } catch (err) {
      if (signal.aborted) throw err;
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 900));
      }
    }
  }
  throw lastErr;
}

export function Viewer3D({
  lang,
  theme = 'dark',
  glbUrl,
  posterUrl,
  mode,
  canTogglePbr,
  isLocked,
  isSample,
  meshStats,
  fileSize,
  onModeChange,
  onPrimaryAction,
  primaryBusy = false,
  overlay,
}: Viewer3DProps) {
  const t = I18N[lang];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const modelRootRef = useRef<THREE.Group | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const ringRef = useRef<THREE.Mesh | null>(null);
  const hemiRef = useRef<THREE.HemisphereLight | null>(null);
  const autoRotateRef = useRef(true);
  const wireframeRef = useRef(false);
  const loadErrorMsgRef = useRef(t.load3dError);
  loadErrorMsgRef.current = t.load3dError;

  const [autoRotate, setAutoRotate] = useState(true);
  const [wireframe, setWireframe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadPct, setLoadPct] = useState(0);
  const [decoding, setDecoding] = useState(false);
  const [meshReady, setMeshReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [loadedStats, setLoadedStats] = useState<{ tris: number; verts: number } | null>(null);

  useEffect(() => {
    autoRotateRef.current = autoRotate;
    if (controlsRef.current) controlsRef.current.autoRotate = autoRotate;
  }, [autoRotate]);

  useEffect(() => {
    wireframeRef.current = wireframe;
    if (!modelRootRef.current) return;
    modelRootRef.current.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => {
          if ('wireframe' in m) {
            (m as THREE.MeshStandardMaterial).wireframe = wireframe;
            m.needsUpdate = true;
          }
        });
      }
    });
  }, [wireframe]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    sceneRef.current = scene;
    const width = container.clientWidth || 640;
    const height = container.clientHeight || 480;

    const camera = new THREE.PerspectiveCamera(38, width / height, 0.05, 100);
    camera.position.set(2.4, 1.45, 2.75);
    cameraRef.current = camera;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    } catch {
      setLoadError(loadErrorMsgRef.current);
      return;
    }
    rendererRef.current = renderer;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    const hemi = new THREE.HemisphereLight(0xdbeafe, theme === 'light' ? 0xcbd5e1 : 0x0b0f18, theme === 'light' ? 0.95 : 0.65);
    scene.add(hemi);
    hemiRef.current = hemi;
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.1);
    keyLight.position.set(3.5, 4.8, 3.2);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.1);
    rimLight.position.set(-3.2, 2.2, -3.4);
    scene.add(rimLight);
    const fillLight = new THREE.DirectionalLight(0xfde68a, 0.45);
    fillLight.position.set(-2.2, -0.5, 2.5);
    scene.add(fillLight);

    const grid = new THREE.GridHelper(6, 20, theme === 'light' ? 0x94a3b8 : 0x1e3a4c, theme === 'light' ? 0xe2e8f0 : 0x141b28);
    grid.position.y = -0.92;
    (Array.isArray(grid.material) ? grid.material : [grid.material]).forEach((m) => {
      m.transparent = true;
      m.opacity = theme === 'light' ? 0.55 : 0.48;
    });
    scene.add(grid);
    gridRef.current = grid;

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 0.96, 64),
      new THREE.MeshBasicMaterial({ color: theme === 'light' ? 0x0284c7 : 0x38bdf8, transparent: true, opacity: theme === 'light' ? 0.28 : 0.24, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.915;
    scene.add(ring);
    ringRef.current = ring;

    const modelRoot = new THREE.Group();
    scene.add(modelRoot);
    modelRootRef.current = modelRoot;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.autoRotate = autoRotateRef.current;
    controls.autoRotateSpeed = 1.65;
    controls.minDistance = 1.1;
    controls.maxDistance = 8;
    controls.target.set(0, 0, 0);
    controls.update();
    controlsRef.current = controls;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(100, entry.contentRect.width);
        const h = Math.max(100, entry.contentRect.height);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    ro.observe(container);

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      envTex.dispose();
      pmrem.dispose();
      renderer.dispose();
      modelRootRef.current = null;
      controlsRef.current = null;
      cameraRef.current = null;
      rendererRef.current = null;
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    const grid = gridRef.current;
    const ring = ringRef.current;
    const hemi = hemiRef.current;
    if (hemi) {
      hemi.groundColor.setHex(theme === 'light' ? 0xcbd5e1 : 0x0b0f18);
      hemi.intensity = theme === 'light' ? 0.95 : 0.65;
    }
    if (grid) {
      const mats = Array.isArray(grid.material) ? grid.material : [grid.material];
      mats.forEach((m, idx) => {
        if ('color' in m) {
          (m as THREE.LineBasicMaterial).color.setHex(
            theme === 'light' ? (idx === 0 ? 0x94a3b8 : 0xcbd5e1) : (idx === 0 ? 0x1e3a4c : 0x141b28),
          );
          m.opacity = theme === 'light' ? 0.52 : 0.48;
        }
      });
    }
    if (ring && ring.material instanceof THREE.MeshBasicMaterial) {
      ring.material.color.setHex(theme === 'light' ? 0x0284c7 : 0x38bdf8);
      ring.material.opacity = theme === 'light' ? 0.3 : 0.24;
    }
  }, [theme]);

  useEffect(() => {
    const modelRoot = modelRootRef.current;
    if (!modelRoot) return;

    while (modelRoot.children.length > 0) {
      const child = modelRoot.children[0];
      modelRoot.remove(child);
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry?.dispose();
          (Array.isArray(m.material) ? m.material : [m.material]).forEach((mat) => mat.dispose());
        }
      });
    }

    if (!glbUrl) {
      setLoadedStats(null);
      setMeshReady(false);
      return;
    }

    const abort = new AbortController();
    let cancelled = false;
    setLoading(true);
    setDecoding(false);
    setLoadPct(0);
    setLoadError(null);
    setMeshReady(false);

    (async () => {
      try {
        const tStart = performance.now();
        const arrayBuf = await fetchWithProgress(glbUrl, (p) => !cancelled && setLoadPct(p), abort.signal);
        if (cancelled) return;
        const tDownloaded = performance.now();
        setDecoding(true);

        const loader = new GLTFLoader();
        const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          loader.parse(arrayBuf, '', resolve as (g: unknown) => void, reject);
        });
        if (cancelled) return;
        const tDecoded = performance.now();

        const root = gltf.scene;
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        const scale = 1.75 / maxDim;
        root.scale.setScalar(scale);
        root.position.set(-center.x * scale, -box.min.y * scale - 0.9, -center.z * scale);

        let tris = 0;
        let verts = 0;
        root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            const geo = mesh.geometry;
            if (geo?.attributes?.position) {
              verts += geo.attributes.position.count;
              tris += geo.index ? Math.floor(geo.index.count / 3) : Math.floor(geo.attributes.position.count / 3);
            }
            (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((m) => {
              if ('wireframe' in m) {
                (m as THREE.MeshStandardMaterial).wireframe = wireframeRef.current;
              }
            });
          }
        });

        modelRoot.add(root);
        if (controlsRef.current && cameraRef.current) {
          controlsRef.current.target.set(0, -0.04, 0);
          controlsRef.current.update();
        }
        if (rendererRef.current && sceneRef.current && cameraRef.current) {
          rendererRef.current.render(sceneRef.current, cameraRef.current);
        }
        const tRendered = performance.now();

        window.__MF_PERF__ = {
          glbUrl,
          glbBytes: arrayBuf.byteLength,
          downloadMs: Math.round(tDownloaded - tStart),
          decodeMs: Math.round(tDecoded - tDownloaded),
          firstRenderMs: Math.round(tRendered - tStart),
          tris,
        };

        setLoadedStats({ tris, verts });
        setMeshReady(true);
        setLoading(false);
        setDecoding(false);
      } catch {
        if (cancelled || abort.signal.aborted) return;
        setLoading(false);
        setDecoding(false);
        setLoadError(loadErrorMsgRef.current);
      }
    })();

    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [glbUrl, retryTick]);

  const handleReset = () => {
    if (cameraRef.current && controlsRef.current) {
      cameraRef.current.position.set(2.4, 1.45, 2.75);
      controlsRef.current.target.set(0, -0.04, 0);
      controlsRef.current.update();
    }
  };

  const displayTris = meshStats?.triangles || loadedStats?.tris || 0;
  const badgeText = isSample ? t.sampleBadge : isLocked || mode === 'clay' ? t.clayBadge : t.pbrBadge;
  const badgeCls = isLocked || (mode === 'clay' && !isSample) ? 'locked' : 'pbr';

  return (
    <section className="panel stage-panel" aria-label="3D Asset Viewer">
      <div className="stage-overlay-top">
        <div className={`hud-pill ${badgeCls}`}>
          {isLocked && !isSample ? <Lock size={13} /> : <Sparkles size={13} />}
          <span>{badgeText}</span>
        </div>

        <div className="hud-pill mono">
          <Box size={13} style={{ opacity: 0.7 }} />
          <span>{displayTris > 0 ? `${displayTris.toLocaleString()} tris` : 'GLB 2.0'}</span>
          {meshStats?.hasPbrTextures && !isLocked && <span style={{ color: '#38bdf8' }}>• PBR</span>}
          {fileSize ? <span style={{ color: '#98a2b3' }}>• {formatBytes(fileSize)}</span> : null}
        </div>
      </div>

      <div className="stage-canvas-wrap">
        {posterUrl && !meshReady && (
          <img
            src={posterUrl}
            alt={t.sampleTitle}
            className="stage-poster-img"
          />
        )}
        <div
          ref={containerRef}
          style={{
            width: '100%',
            height: '100%',
            position: 'absolute',
            inset: 0,
            opacity: meshReady ? 1 : 0,
            transition: 'opacity 0.35s ease',
          }}
        />
        {overlay}
        {loading && !overlay && (
          <div className="viewer-loading">
            <Loader2 size={18} className="spin" />
            <span>{decoding ? t.decoding3d : t.loading3d(loadPct)}</span>
            <div className="viewer-progress-track">
              <div className="viewer-progress-bar" style={{ width: `${decoding ? 100 : loadPct}%` }} />
            </div>
          </div>
        )}
        {loadError && !loading && (
          <div className="viewer-loading" style={{ color: '#fda4af' }}>
            <span>{loadError}</span>
            <button type="button" className="btn-outline" style={{ padding: '5px 12px', fontSize: 12 }} onClick={() => setRetryTick((v) => v + 1)}>
              <RotateCcw size={13} />
              <span>{t.retryBtn}</span>
            </button>
          </div>
        )}
        <div className="drag-hint-pill">{t.dragHint}</div>
      </div>

      <div className="stage-footer-bar">
        <div className="viewer-tools">
          <div className="seg-toggle" role="group" aria-label="Material view">
            <button type="button" className={`seg-btn ${mode === 'clay' ? 'active' : ''}`} onClick={() => onModeChange('clay')}>
              {t.clayMode}
            </button>
            <button
              type="button"
              className={`seg-btn ${mode === 'pbr' ? 'active' : ''}`}
              onClick={() => onModeChange('pbr')}
              disabled={!canTogglePbr && !isLocked}
            >
              {isLocked && <Lock size={11} />}
              {t.pbrMode}
            </button>
          </div>

          <button type="button" className={`tool-btn ${autoRotate ? 'active' : ''}`} onClick={() => setAutoRotate((v) => !v)}>
            <RotateCw size={13} />
            <span className="hide-xs">{t.autoRotate}</span>
          </button>
          <button type="button" className={`tool-btn ${wireframe ? 'active' : ''}`} onClick={() => setWireframe((v) => !v)}>
            <Grid3X3 size={13} />
            <span className="hide-xs">{t.wireframe}</span>
          </button>
          <button type="button" className="tool-btn" onClick={handleReset}>
            <RotateCcw size={13} />
            <span className="hide-xs">{t.resetCam}</span>
          </button>
        </div>

        <button type="button" className="btn-primary" onClick={onPrimaryAction} disabled={!glbUrl || primaryBusy}>
          {primaryBusy ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
          <span>{primaryBusy ? t.downloading : t.downloadFullBtn}</span>
        </button>
      </div>
    </section>
  );
}
export default Viewer3D;
