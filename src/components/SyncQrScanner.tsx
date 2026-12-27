import jsQR from 'jsqr';
import {CameraOff, Loader2, X} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {getAppPlatform} from '../services/nativeBridge';

interface SyncQrScannerProps {
  label?: string;
  onScan: (decodedText: string) => void;
  onCancel: () => void;
}

export function SyncQrScanner({
  label = 'Point your camera at the QR code',
  onScan,
  onCancel,
}: SyncQrScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [status, setStatus] = useState<'starting' | 'scanning' | 'error'>('starting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId: number | null = null;
    let lastScanMs = 0;

    const stopStream = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (stream) {
        for (const t of stream.getTracks()) {
          t.stop();
        }
        stream = null;
      }
    };

    const start = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        const platform = getAppPlatform();
        setStatus('error');
        setErrorMsg(
          platform === 'ios'
            ? 'Camera unavailable in this iOS shell. On a real iPhone, add NSCameraUsageDescription and NSMicrophoneUsageDescription to Info.plist (the Simulator has no camera). You can paste the link instead.'
            : 'Camera QR scanning is unavailable in this browser. Paste the sync link instead.'
        );
        return;
      }

      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {facingMode: {ideal: 'environment'}},
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({video: true, audio: false});
        }

        if (cancelled) {
          stopStream();
          return;
        }

        const video = videoRef.current;
        if (!video) {
          stopStream();
          return;
        }
        video.srcObject = stream;
        await video.play();
        setStatus('scanning');

        const scanFrame = (now: number) => {
          if (cancelled) return;
          if (now - lastScanMs >= 120 && video.readyState >= 2) {
            lastScanMs = now;
            const w = video.videoWidth;
            const h = video.videoHeight;
            const canvas = canvasRef.current;
            if (canvas && w > 0 && h > 0) {
              // Downscale to <= 640px wide for fast, battery-friendly decoding
              const scale = Math.min(1, 640 / w);
              const cw = Math.max(1, Math.round(w * scale));
              const ch = Math.max(1, Math.round(h * scale));
              if (canvas.width !== cw || canvas.height !== ch) {
                canvas.width = cw;
                canvas.height = ch;
              }
              const ctx = canvas.getContext('2d', {willReadFrequently: true});
              if (ctx) {
                ctx.drawImage(video, 0, 0, cw, ch);
                const img = ctx.getImageData(0, 0, cw, ch);
                const decoded = jsQR(img.data, cw, ch, {inversionAttempts: 'dontInvert'});
                if (decoded?.data) {
                  stopStream();
                  onScanRef.current(decoded.data);
                  return;
                }
              }
            }
          }
          rafId = requestAnimationFrame(scanFrame);
        };

        rafId = requestAnimationFrame(scanFrame);
      } catch (err) {
        if (!cancelled) {
          setStatus('error');
          setErrorMsg(
            err instanceof Error
              ? `Camera permission denied or unavailable: ${err.message}`
              : 'Could not open camera for QR scanning.'
          );
        }
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, []);

  return (
    <div className="rounded-xl border border-slate-300 bg-slate-950 overflow-hidden text-white">
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 text-xs">
        <span className="font-semibold truncate">{label}</span>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Close QR scanner"
          className="p-1 rounded-md text-slate-300 hover:text-white hover:bg-slate-800 shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="relative aspect-square max-h-64 w-full flex items-center justify-center bg-slate-950">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`w-full h-full object-cover ${status === 'scanning' ? 'opacity-100' : 'opacity-0'}`}
        />
        <canvas ref={canvasRef} className="hidden" />
        {status === 'scanning' && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-44 h-44 rounded-2xl border-2 border-amber-400/90 shadow-[0_0_0_999px_rgba(2,6,23,0.45)]" />
          </div>
        )}
        {status === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-slate-300">
            <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
            Starting camera…
          </div>
        )}
        {status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-5 text-center text-xs text-slate-200">
            <CameraOff className="w-6 h-6 text-amber-400" />
            <p>{errorMsg}</p>
            <button
              type="button"
              onClick={onCancel}
              className="mt-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold"
            >
              Close Scanner
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
