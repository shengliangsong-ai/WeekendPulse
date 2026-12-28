import jsQR from 'jsqr';
import {CameraOff, Image as ImageIcon, Loader2, RefreshCw, X} from 'lucide-react';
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [status, setStatus] = useState<'starting' | 'scanning' | 'error'>('starting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [decodingImage, setDecodingImage] = useState(false);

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
      setStatus('starting');
      setErrorMsg(null);
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        const platform = getAppPlatform();
        setStatus('error');
        setErrorMsg(
          platform === 'ios'
            ? 'Camera unavailable in this iOS shell. On a real iPhone, add NSCameraUsageDescription and NSMicrophoneUsageDescription to Info.plist (the Simulator has no camera). Use "Scan Photo" or paste the link instead.'
            : 'Camera QR scanning is unavailable in this browser. Use "Scan Photo" or paste the sync link instead.'
        );
        return;
      }

      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {facingMode: {ideal: facingMode}},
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

        type BarcodeDetectorLike = {
          detect: (source: CanvasImageSource) => Promise<Array<{rawValue?: string}>>;
        };
        const BarcodeDetectorCtor = (
          window as Window & {
            BarcodeDetector?: new (opts?: {formats?: string[]}) => BarcodeDetectorLike;
          }
        ).BarcodeDetector;
        let nativeDetector: BarcodeDetectorLike | null = null;
        if (BarcodeDetectorCtor) {
          try {
            nativeDetector = new BarcodeDetectorCtor({formats: ['qr_code']});
          } catch {
            nativeDetector = null;
          }
        }
        let nativeDetectInFlight = false;

        const scanFrame = (now: number) => {
          if (cancelled) return;
          if (now - lastScanMs >= 120 && video.readyState >= 2) {
            lastScanMs = now;
            if (nativeDetector && !nativeDetectInFlight) {
              nativeDetectInFlight = true;
              void nativeDetector
                .detect(video)
                .then((codes) => {
                  if (cancelled) return;
                  const match = codes.find((c) => typeof c.rawValue === 'string' && c.rawValue);
                  if (match?.rawValue) {
                    stopStream();
                    onScanRef.current(match.rawValue);
                  }
                })
                .catch(() => {
                  // Disable failing native detector and continue with jsQR fallback
                  nativeDetector = null;
                })
                .finally(() => {
                  nativeDetectInFlight = false;
                });
            } else if (!nativeDetector) {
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
                  const decoded = jsQR(img.data, cw, ch, {inversionAttempts: 'attemptBoth'});
                  if (decoded?.data) {
                    stopStream();
                    onScanRef.current(decoded.data);
                    return;
                  }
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
  }, [facingMode]);

  const handleScanImageFile = async (file: File | null) => {
    if (!file) return;
    setImageError(null);
    setDecodingImage(true);
    try {
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.decoding = 'async';
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('Could not read that image file.'));
          img.src = objectUrl;
        });

        const canvas = document.createElement('canvas');
        const maxDim = 1280;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext('2d', {willReadFrequently: true});
        if (!ctx) throw new Error('Canvas unavailable for QR decoding.');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(pixels.data, canvas.width, canvas.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (!decoded?.data) {
          throw new Error('No QR code found in that image. Try cropping closer to the QR square.');
        }
        onScanRef.current(decoded.data);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Failed scanning QR image.');
    } finally {
      setDecodingImage(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden text-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-100 border-b border-slate-200 text-xs">
        <span className="font-semibold text-slate-800 truncate">{label}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
            aria-label="Flip camera"
            title="Switch front/rear camera"
            className="min-h-[30px] px-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 text-[11px] font-semibold"
          >
            <RefreshCw className="w-3 h-3" />
            Flip
          </button>
          <button
            type="button"
            disabled={decodingImage}
            onClick={() => fileInputRef.current?.click()}
            aria-label="Scan QR from photo or screenshot"
            className="min-h-[30px] px-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 text-[11px] font-semibold"
          >
            <ImageIcon className="w-3 h-3" />
            {decodingImage ? 'Reading…' : 'Photo'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              void handleScanImageFile(file);
            }}
          />
          <button
            type="button"
            onClick={onCancel}
            aria-label="Hide camera"
            className="min-h-[30px] px-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 text-[11px] font-semibold"
          >
            <X className="w-3 h-3" />
            Hide
          </button>
        </div>
      </div>

      {imageError && (
        <div
          role="alert"
          className="bg-rose-900/90 text-rose-100 text-[11px] font-medium px-3 py-2 border-b border-rose-700"
        >
          {imageError}
        </div>
      )}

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
            <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                Scan Photo / Screenshot
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold"
              >
                Close Scanner
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
