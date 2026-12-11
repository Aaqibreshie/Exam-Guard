'use client';

import { useEffect, useRef, useState, use } from 'react';
import { createClient } from '@/lib/supabase/client';

export default function MobileSidecarPage({ params }) {
  const { id: sessionId } = use(params);
  const [supabase] = useState(() => createClient());

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const channelRef = useRef(null);
  const streamRef = useRef(null);

  const [connected, setConnected] = useState(false);
  const connectedRef = useRef(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState('environment'); // Default to rear camera for desk view
  const [snapshotsSent, setSnapshotsSent] = useState(0);
  const [error, setError] = useState(null);

  const captureAndBroadcastFrame = async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const channel = channelRef.current;
    if (!video || !canvas || !channel || !connectedRef.current || video.readyState < 2) return;

    try {
      canvas.width = 240;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL('image/jpeg', 0.45);

      const status = await channel.send({
        type: 'broadcast',
        event: 'sidecar_frame',
        payload: {
          timestamp: Date.now(),
          image
        }
      });
      if (status === 'ok') {
        setSnapshotsSent(prev => prev + 1);
      }
    } catch (frameErr) {
      console.warn('Could not capture sidecar snapshot:', frameErr);
    }
  };

  useEffect(() => {
    let mounted = true;
    let reconnectTimer = null;

    const connectChannel = () => {
      if (!mounted) return;
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }

      const channel = supabase.channel(`proctor-sidecar-${sessionId}`);
      channelRef.current = channel;
      channel.subscribe((status) => {
        if (!mounted || channelRef.current !== channel) return;
        if (status === 'SUBSCRIBED') {
          connectedRef.current = true;
          setConnected(true);
          channel.send({
            type: 'broadcast',
            event: 'sidecar_connected',
            payload: { timestamp: Date.now() }
          });
          setTimeout(() => {
            if (mounted && channelRef.current === channel) captureAndBroadcastFrame();
          }, 800);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          connectedRef.current = false;
          setConnected(false);
          if (!reconnectTimer && mounted) {
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              connectChannel();
            }, 3000);
          }
        }
      });
    };

    connectChannel();

    // Heartbeat every 3s for student watchdog
    const heartbeatInterval = setInterval(() => {
      if (channelRef.current && connectedRef.current) {
        channelRef.current.send({
          type: 'broadcast',
          event: 'sidecar_heartbeat',
          payload: { timestamp: Date.now() }
        });
      }
    }, 3000);

    // Periodic low-res JPEG desk snapshot every 5s for live teacher inspection
    const frameInterval = setInterval(() => {
      captureAndBroadcastFrame();
    }, 5000);

    const handlePageHide = () => {
      if (channelRef.current && connectedRef.current) {
        channelRef.current.send({
          type: 'broadcast',
          event: 'sidecar_disconnected',
          payload: { timestamp: Date.now() }
        });
      }
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      mounted = false;
      connectedRef.current = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(heartbeatInterval);
      clearInterval(frameInterval);
      window.removeEventListener('pagehide', handlePageHide);
      if (channelRef.current) {
        const activeChannel = channelRef.current;
        channelRef.current = null;
        Promise.resolve(
          activeChannel.send({
            type: 'broadcast',
            event: 'sidecar_disconnected',
            payload: { timestamp: Date.now() }
          })
        )
          .catch(() => {})
          .finally(() => {
            supabase.removeChannel(activeChannel);
          });
      }
    };
  }, [sessionId, supabase]);

  useEffect(() => {
    let cancelled = false;
    startCamera(facingMode, () => cancelled);
    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
    };
  }, [facingMode]);

  async function startCamera(mode, isCancelled = () => false) {
    try {
      setError(null);
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera access requires HTTPS or a supported mobile browser.');
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: mode,
          width: { ideal: 640 },
          height: { ideal: 480 }
        },
        audio: false
      });

      if (isCancelled()) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          if (!isCancelled()) {
            setCameraActive(false);
            setError('Mobile camera stream ended. Tap Retry or Flip Camera.');
          }
        });
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
        if (!isCancelled()) {
          setCameraActive(true);
        }
      }
    } catch (err) {
      if (isCancelled()) return;
      console.error('Camera access error:', err);
      setCameraActive(false);
      setError(`Camera error: ${err.message}. Please allow camera permissions in your mobile browser.`);
    }
  }

  const toggleCamera = () => {
    const nextMode = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextMode);
  };

  return (
    <div style={{
      minHeight: '100vh',
      background: '#0a0f1d',
      color: '#ffffff',
      display: 'flex',
      flexDirection: 'column',
      fontFamily: 'sans-serif'
    }}>
      <canvas ref={canvasRef} style={{ display: 'none' }} />

      {/* Header */}
      <div style={{
        padding: '16px 20px',
        background: 'rgba(15, 23, 42, 0.85)',
        backdropFilter: 'blur(12px)',
        borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '1.2rem' }}>🛡️</span>
          <div>
            <h1 style={{ fontSize: '1rem', fontWeight: 700, margin: 0 }}>ExamGuard Sidecar</h1>
            <span style={{ fontSize: '0.75rem', color: connected ? '#34d399' : '#fb7185' }}>
              {connected ? `● Paired • ${snapshotsSent} desk frame${snapshotsSent === 1 ? '' : 's'} synced` : '○ Connecting to Session...'}
            </span>
          </div>
        </div>

        <button
          onClick={toggleCamera}
          style={{
            background: 'rgba(255, 255, 255, 0.1)',
            border: '1px solid rgba(255, 255, 255, 0.2)',
            color: '#ffffff',
            padding: '6px 12px',
            borderRadius: '8px',
            fontSize: '0.8rem',
            cursor: 'pointer'
          }}
        >
          🔄 Flip Camera
        </button>
      </div>

      {/* Video Viewport */}
      <div style={{
        flex: 1,
        position: 'relative',
        background: '#000000',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden'
      }}>
        {error ? (
          <div style={{ padding: '24px', textAlign: 'center', color: '#fb7185', maxWidth: '320px' }}>
            <div style={{ fontSize: '2.5rem', marginBottom: '12px' }}>⚠️</div>
            <p style={{ marginBottom: '16px', fontSize: '0.9rem', lineHeight: 1.5 }}>{error}</p>
            <button
              type="button"
              onClick={() => startCamera(facingMode)}
              style={{
                background: '#059669',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                padding: '10px 18px',
                fontSize: '0.88rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Retry Camera
            </button>
          </div>
        ) : (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover'
            }}
          />
        )}

        {/* Framing Guide Overlay */}
        <div style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          border: '2px dashed rgba(99, 102, 241, 0.4)',
          margin: '20px',
          borderRadius: '16px',
          pointerEvents: 'none',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '16px'
        }}>
          <div style={{
            background: 'rgba(0, 0, 0, 0.65)',
            backdropFilter: 'blur(8px)',
            padding: '8px 14px',
            borderRadius: '8px',
            fontSize: '0.8rem',
            color: '#ffffff',
            alignSelf: 'center',
            textAlign: 'center'
          }}>
            📐 Position your phone on your side so your <strong>desk, keyboard, and hands</strong> are visible.
          </div>

          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <span style={{
              background: cameraActive ? 'rgba(16, 185, 129, 0.2)' : 'rgba(244, 63, 94, 0.2)',
              border: `1px solid ${cameraActive ? '#34d399' : '#fb7185'}`,
              color: cameraActive ? '#34d399' : '#fb7185',
              padding: '6px 14px',
              borderRadius: '20px',
              fontSize: '0.75rem',
              fontWeight: 600
            }}>
              {cameraActive ? '🔴 LIVE PROCTOR STREAM ACTIVE' : 'INITIALIZING SENSORS...'}
            </span>
          </div>
        </div>
      </div>

      {/* Footer Instructions */}
      <div style={{
        padding: '14px 20px',
        background: 'rgba(15, 23, 42, 0.95)',
        borderTop: '1px solid rgba(255, 255, 255, 0.1)',
        fontSize: '0.8rem',
        color: '#94a3b8',
        textAlign: 'center'
      }}>
        Keep this screen open and active throughout your examination.
      </div>
    </div>
  );
}
