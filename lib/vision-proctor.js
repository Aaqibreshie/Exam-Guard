/**
 * Intelligent Vision Proctoring Engine for ExamGuard
 *
 * Calibrated for strict tamper resistance with low false positives:
 * 1. Detects missing/denied permissions & mid-exam camera stream termination.
 * 2. Detects covered/obstructed camera lenses (finger over lens, dark shutter, half-closed lid).
 * 3. Uses native FaceDetector exclusively when supported (no hallucinated desk fallbacks).
 * 4. Upgrades fallback YCbCr tracker with minimum luminance, RGB skin dominance,
 *    facial feature edge/contrast verification, and bounded coverage ratios.
 */

export class VisionProctor {
  constructor({
    onStatusUpdate,
    onViolation,
    lookAwayThresholdSec = 7,
    absentThresholdSec = 5,
    obstructedThresholdSec = 4,
    multiFaceThresholdSec = 1.6,
    repeatedGlanceWindowSec = 25,
    repeatedGlanceThreshold = 3
  } = {}) {
    this.onStatusUpdate = onStatusUpdate;
    this.onViolation = onViolation;
    this.lookAwayThresholdSec = lookAwayThresholdSec;
    this.absentThresholdSec = absentThresholdSec;
    this.obstructedThresholdSec = obstructedThresholdSec;
    this.multiFaceThresholdSec = multiFaceThresholdSec;
    this.repeatedGlanceWindowSec = repeatedGlanceWindowSec;
    this.repeatedGlanceThreshold = repeatedGlanceThreshold;

    this.stream = null;
    this.videoTrack = null;
    this.videoElement = null;
    this.canvas = null;
    this.ctx = null;
    this.snapshotCanvas = null;
    this.snapshotCtx = null;
    this.lastEvidenceCaptureTime = 0;
    this.isRunning = false;
    this._stopRequested = false;
    this.lastMultiFaceTime = 0;
    this.intervalId = null;

    // Temporal State & Exponential Moving Average (EMA) Smoothing
    this.smoothedX = 0.5;
    this.smoothedY = 0.5;
    this.hasInitializedSmoothing = false;
    this.lastCentroid = null;
    this.lastSuddenMoveTime = 0;

    // Absence, Obstruction & Sustained Head Turn Tracking
    this.absentStartTime = null;
    this.hasLoggedAbsent = false;
    this.obstructedStartTime = null;
    this.lastLoggedObstructedTime = 0;
    this.multiFaceStartTime = null;
    this.headTurnStartTime = null;
    this.hasLoggedHeadTurn = false;
    this.hasLoggedStreamLost = false;

    // Repeated Directional Glance History
    this.glanceHistory = [];
    this.currentGlance = null;
    this.lastReportedRepeatedGlanceTime = 0;

    this.nativeFaceDetector = null;
    this.mpFaceDetector = null;
    this._mpLoading = false;
    this._isProcessingFrame = false;
    this._nativeConfirmedCount = 0;
    this._nativeEmptyStreak = 0;
    this._muteStartedAt = null;
    this.muteGraceTimer = null;
    this._onTrackLost = this._onTrackLost.bind(this);
  }

  async _initMediaPipe() {
    if (typeof window === 'undefined' || this._mpLoading || this.mpFaceDetector) return;
    this._mpLoading = true;
    try {
      const { FilesetResolver, FaceDetector } = await import('@mediapipe/tasks-vision');
      const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      if (this._stopRequested) return;
      const detector = await FaceDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: '/mediapipe/blaze_face_short_range.tflite',
          delegate: 'CPU',
        },
        runningMode: 'IMAGE',
        minDetectionConfidence: 0.60,
        minSuppressionThreshold: 0.25,
      });
      if (this._stopRequested) {
        detector.close?.();
        return;
      }
      this.mpFaceDetector = detector;
    } catch (err) {
      console.warn('MediaPipe BlazeFace unavailable, using fallback detector:', err?.message || err);
    } finally {
      this._mpLoading = false;
    }
  }

  _onTrackLost(reason = 'Camera stream stopped or permission was revoked.') {
    if (!this.isRunning || this.hasLoggedStreamLost) return;
    this.hasLoggedStreamLost = true;
    this.onStatusUpdate?.({
      isActive: false,
      hasPermissionError: true,
      faceCount: 0,
      isFocused: false,
      statusText: '🚫 Camera Disconnected',
      gazeDirection: 'blocked'
    });
    this.onViolation?.('camera_permission_denied', reason);
  }

  async start(videoElement) {
    if (this.isRunning) return { success: true };
    this._stopRequested = false;
    this.videoElement = videoElement;
    this.hasLoggedStreamLost = false;

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'Camera API not supported or blocked in this browser.';
      this.onStatusUpdate?.({
        isActive: false,
        hasPermissionError: true,
        isDenied: true,
        faceCount: 0,
        isFocused: false,
        statusText: msg
      });
      return { success: false, error: 'unsupported', isDenied: true, message: msg };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user'
        },
        audio: false
      });

      if (this._stopRequested) {
        stream.getTracks().forEach(t => t.stop());
        return { success: false, aborted: true };
      }

      this.stream = stream;

      const [track] = this.stream.getVideoTracks();
      if (!track || track.readyState !== 'live') {
        throw new Error('Camera video track is not active.');
      }

      this.videoTrack = track;
      track.addEventListener('ended', () => this._onTrackLost('Webcam feed ended or camera was disabled during exam.'));
      track.addEventListener('mute', () => {
        if (!this.isRunning) return;
        this._muteStartedAt = this._muteStartedAt || Date.now();
        if (!this.muteGraceTimer) {
          this.muteGraceTimer = setTimeout(() => {
            this.muteGraceTimer = null;
            if (this.isRunning && this.videoTrack?.muted) {
              this._onTrackLost('Webcam stream muted or covered by hardware shutter.');
            }
          }, 3000);
        }
      });
      track.addEventListener('unmute', () => {
        this._muteStartedAt = null;
        if (this.muteGraceTimer) {
          clearTimeout(this.muteGraceTimer);
          this.muteGraceTimer = null;
        }
      });

      if (this.videoElement) {
        this.videoElement.srcObject = this.stream;
        await this.videoElement.play().catch(() => {});
      }

      if (this._stopRequested) {
        this.stop();
        return { success: false, aborted: true };
      }

      this.canvas = document.createElement('canvas');
      this.canvas.width = 160;
      this.canvas.height = 120;
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

      if (typeof window !== 'undefined' && 'FaceDetector' in window) {
        try {
          // @ts-ignore
          this.nativeFaceDetector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 4 });
        } catch {
          this.nativeFaceDetector = null;
        }
      }

      // Initialize same-origin MediaPipe BlazeFace neural face detector (works in Brave, Chrome, Safari, Firefox)
      this._initMediaPipe();

      this.isRunning = true;
      this.intervalId = setInterval(() => this._processFrame(), 400);

      this.onStatusUpdate?.({
        isActive: true,
        hasPermissionError: false,
        faceCount: 1,
        isFocused: true,
        statusText: 'Webcam Proctor Active',
        gazeDirection: 'center'
      });

      return { success: true };
    } catch (err) {
      const isDenied = err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError';
      const statusMsg = isDenied
        ? 'Camera permission denied by user.'
        : `Camera unavailable: ${err.message}`;

      this.onStatusUpdate?.({
        isActive: false,
        hasPermissionError: true,
        isDenied,
        faceCount: 0,
        isFocused: false,
        statusText: statusMsg
      });

      return { success: false, error: err.name || 'CameraError', isDenied, message: statusMsg };
    }
  }

  stop() {
    this._stopRequested = true;
    this.isRunning = false;
    this._isProcessingFrame = false;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.muteGraceTimer) {
      clearTimeout(this.muteGraceTimer);
      this.muteGraceTimer = null;
    }
    this._muteStartedAt = null;
    if (this.stream) {
      this.stream.getTracks().forEach(track => track.stop());
      this.stream = null;
    }
    this.videoTrack = null;
    if (this.videoElement) {
      this.videoElement.srcObject = null;
    }
    this.snapshotCanvas = null;
    this.snapshotCtx = null;
    if (this.mpFaceDetector) {
      try {
        this.mpFaceDetector.close?.();
      } catch {}
      this.mpFaceDetector = null;
    }
  }

  captureCompressedSnapshot(minIntervalMs = 25000) {
    if (!this.isRunning || !this.videoElement || this.videoElement.readyState < 2) {
      return null;
    }

    const now = Date.now();
    if (now - this.lastEvidenceCaptureTime < minIntervalMs) {
      return null;
    }

    try {
      if (!this.snapshotCanvas) {
        this.snapshotCanvas = document.createElement('canvas');
        this.snapshotCanvas.width = 240;
        this.snapshotCanvas.height = 180;
        this.snapshotCtx = this.snapshotCanvas.getContext('2d');
      }
      if (!this.snapshotCtx) return null;

      this.snapshotCtx.drawImage(this.videoElement, 0, 0, 240, 180);
      const dataUrl = this.snapshotCanvas.toDataURL('image/jpeg', 0.4);
      if (!dataUrl || !dataUrl.startsWith('data:image/jpeg;base64,') || dataUrl.length > 68000) {
        return null;
      }

      this.lastEvidenceCaptureTime = now;
      return dataUrl;
    } catch {
      return null;
    }
  }

  async _processFrame() {
    if (!this.isRunning || !this.videoElement || this._isProcessingFrame) return;

    // Detect if track stopped or remained muted past 3s grace mid-exam
    if (!this.videoTrack || this.videoTrack.readyState !== 'live') {
      this._onTrackLost('Camera stream became inactive or blocked during the examination.');
      return;
    }
    if (this.videoTrack.muted) {
      this._muteStartedAt = this._muteStartedAt || Date.now();
      if (Date.now() - this._muteStartedAt >= 3000) {
        this._onTrackLost('Camera stream became inactive or blocked during the examination.');
      }
      return;
    }
    this._muteStartedAt = null;

    if (this.videoElement.readyState < 2) return;

    this._isProcessingFrame = true;
    try {
      this.ctx.drawImage(this.videoElement, 0, 0, this.canvas.width, this.canvas.height);
      const width = this.canvas.width;
      const height = this.canvas.height;
      const imgData = this.ctx.getImageData(0, 0, width, height);
      const frameStats = this._analyzeFrameIntegrity(imgData.data, width, height);
      const now = Date.now();

      // -------------------------------------------------------------
      // CHECK 0A: Hard Obstruction (Dark lid, bright solid cover, featureless blur)
      // -------------------------------------------------------------
      const isHardObstructed =
        (frameStats.meanY < 26 && frameStats.edgeEnergy < 4.5) ||
        (frameStats.lumaStdDev < 15 && frameStats.edgeEnergy < 3.5);

      const handleObstructedFrame = () => {
        if (!this.obstructedStartTime) this.obstructedStartTime = now;
        const obstructedSec = (now - this.obstructedStartTime) / 1000;

        if (obstructedSec >= this.obstructedThresholdSec && (now - this.lastLoggedObstructedTime > 15000)) {
          this.lastLoggedObstructedTime = now;
          this.onViolation?.('camera_obstructed', frameStats.reason);
        }

        this.absentStartTime = null;
        this.hasLoggedAbsent = false;
        this.multiFaceStartTime = null;
        this.currentGlance = null;
        this.headTurnStartTime = null;
        this.lastCentroid = null;
        this.hasInitializedSmoothing = false;

        this.onStatusUpdate?.({
          isActive: true,
          hasPermissionError: false,
          faceCount: 0,
          isFocused: false,
          isObstructed: true,
          statusText: `🚫 Camera Obstructed (${Math.round(obstructedSec)}s)`,
          gazeDirection: 'obstructed'
        });
      };

      if (isHardObstructed) {
        handleObstructedFrame();
        return;
      }

      let faces = [];
      let usedDetector = false;

      // 1. Primary: Self-hosted MediaPipe BlazeFace neural network (works reliably across skin tones, lighting & Brave)
      if (this.mpFaceDetector) {
        try {
          const mpResult = this.mpFaceDetector.detect(imgData);
          if (!this.isRunning) return;
          const detections = Array.isArray(mpResult?.detections) ? mpResult.detections : [];
          faces = this._deduplicateFaces(
            detections
              .map((det) => {
                const bb = det?.boundingBox;
                if (!bb) return null;
                const score = typeof det?.categories?.[0]?.score === 'number' ? det.categories[0].score : 1;
                return {
                  x: bb.originX,
                  y: bb.originY,
                  width: bb.width,
                  height: bb.height,
                  score,
                  keypoints: Array.isArray(det?.keypoints) ? det.keypoints : null,
                };
              })
              .filter(Boolean)
          );
          usedDetector = true;
        } catch {
          try {
            this.mpFaceDetector.close?.();
          } catch {}
          this.mpFaceDetector = null;
          usedDetector = false;
        }
      }

      // 2. Secondary: Native Browser Face Detector when supported
      if (!usedDetector && this.nativeFaceDetector) {
        try {
          const rawNative = await this.nativeFaceDetector.detect(this.canvas);
          if (!this.isRunning) return;
          if (Array.isArray(rawNative) && rawNative.length > 0) {
            faces = this._deduplicateFaces(
              rawNative
                .map((det) => {
                  const bb = det?.boundingBox || det;
                  if (!bb) return null;
                  return {
                    x: bb.x ?? bb.left ?? 0,
                    y: bb.y ?? bb.top ?? 0,
                    width: bb.width ?? 0,
                    height: bb.height ?? 0,
                    score: 1,
                  };
                })
                .filter(Boolean)
            );
            usedDetector = true;
            this._nativeConfirmedCount++;
            this._nativeEmptyStreak = 0;
          } else {
            this._nativeEmptyStreak++;
            if (this._nativeConfirmedCount > 0) {
              usedDetector = true;
            }
          }
        } catch {
          this.nativeFaceDetector = null;
          usedDetector = false;
        }
      }

      if (!this.isRunning) return;

      // 3. Fallback CV cluster detector while ML boots or if WASM unavailable
      if (!usedDetector) {
        faces = this._fallbackDetectFace(frameStats);
      }

      const faceCount = faces.length;

      // Only classify soft skin/close-range lens cover as obstructed when no face is detected
      if (faceCount === 0 && frameStats.isObstructed) {
        handleObstructedFrame();
        return;
      }
      this.obstructedStartTime = null;

      // -------------------------------------------------------------
      // CASE A: 0 Faces Detected (Student Left Desk / Lid Partially Closed)
      // -------------------------------------------------------------
      if (faceCount === 0) {
        // Do not penalize candidate while MediaPipe BlazeFace WASM finishes initializing
        if (this._mpLoading) {
          this.onStatusUpdate?.({
            isActive: true,
            hasPermissionError: false,
            faceCount: 1,
            isFocused: true,
            statusText: 'Calibrating AI Proctor...',
            gazeDirection: 'center'
          });
          return;
        }
        if (!this.absentStartTime) this.absentStartTime = now;
        const absentDurationSec = (now - this.absentStartTime) / 1000;

        if (absentDurationSec >= this.absentThresholdSec && !this.hasLoggedAbsent) {
          this.hasLoggedAbsent = true;
          this.onViolation?.('student_absent', `Face not visible in camera frame for ${Math.round(absentDurationSec)}s`);
        }

        this.multiFaceStartTime = null;
        this.currentGlance = null;
        this.headTurnStartTime = null;
        this.hasLoggedHeadTurn = false;
        this.lastCentroid = null;
        this.hasInitializedSmoothing = false;

        this.onStatusUpdate?.({
          isActive: true,
          hasPermissionError: false,
          faceCount: 0,
          isFocused: false,
          statusText: `⚠️ Face Not Visible (${Math.round(absentDurationSec)}s)`,
          gazeDirection: 'absent'
        });
        return;
      } else {
        this.absentStartTime = null;
        this.hasLoggedAbsent = false;
      }

      // -------------------------------------------------------------
      // CASE B: Multiple Faces Detected (require sustained confirmation to ignore hand/shadow flickers)
      // -------------------------------------------------------------
      if (faceCount > 1) {
        if (!this.multiFaceStartTime) this.multiFaceStartTime = now;
        const multiFaceDurationSec = (now - this.multiFaceStartTime) / 1000;

        this.currentGlance = null;
        this.headTurnStartTime = null;
        this.hasLoggedHeadTurn = false;
        this.lastCentroid = null;
        this.hasInitializedSmoothing = false;

        if (multiFaceDurationSec >= this.multiFaceThresholdSec && (now - this.lastMultiFaceTime > 15000)) {
          this.lastMultiFaceTime = now;
          this.onViolation?.('multiple_faces_detected', `Multiple persons (${faceCount} faces) detected in camera frame`);
        }
        this.onStatusUpdate?.({
          isActive: true,
          hasPermissionError: false,
          faceCount,
          isFocused: false,
          statusText: multiFaceDurationSec >= this.multiFaceThresholdSec
            ? `🚨 Multiple Faces Detected (${faceCount})`
            : `⚠️ Verifying Frame (${faceCount} faces)`,
          gazeDirection: 'multiple'
        });
        return;
      }
      this.multiFaceStartTime = null;

      // -------------------------------------------------------------
      // CASE C: 1 Face Detected - Head Pose & Glance Analysis
      // -------------------------------------------------------------
      const face = faces[0];
      const box = face.boundingBox || face;
      const rawCenterX = (box.x + box.width / 2) / width;
      const rawCenterY = (box.y + box.height / 2) / height;

      if (!this.hasInitializedSmoothing) {
        this.smoothedX = rawCenterX;
        this.smoothedY = rawCenterY;
        this.hasInitializedSmoothing = true;
      } else {
        this.smoothedX = this.smoothedX * 0.65 + rawCenterX * 0.35;
        this.smoothedY = this.smoothedY * 0.65 + rawCenterY * 0.35;
      }

      if (this.lastCentroid) {
        const dt = Math.max(0.1, (now - this.lastCentroid.timestamp) / 1000);
        const dx = Math.abs(this.smoothedX - this.lastCentroid.x);
        const dy = Math.abs(this.smoothedY - this.lastCentroid.y);
        const velocity = Math.sqrt(dx * dx + dy * dy) / dt;

        if (velocity > 0.95 && (now - this.lastSuddenMoveTime > 12000)) {
          if (this.smoothedX < 0.20 || this.smoothedX > 0.80 || this.smoothedY > 0.85) {
            this.lastSuddenMoveTime = now;
            this.onViolation?.('sudden_movement_detected', 'Sudden drastic head whip / erratic movement detected towards off-screen area');
          }
        }
      }
      this.lastCentroid = { x: this.smoothedX, y: this.smoothedY, timestamp: now };

      // Natural screen bounds + facial keypoint yaw/pitch/occlusion pose analysis
      const isNaturalReadingX = this.smoothedX >= 0.16 && this.smoothedX <= 0.84;
      const isNaturalReadingY = this.smoothedY >= 0.10 && this.smoothedY <= 0.88;
      const headPose = this._analyzeHeadPose(face, width, height);

      let gazeDirection = 'center';
      let isOffScreen = false;

      if (!isNaturalReadingX || !isNaturalReadingY) {
        isOffScreen = true;
        // Mirrored webcam feed aligns student's anatomical left/right with inverted raw X
        if (this.smoothedX < 0.16) gazeDirection = 'right';
        else if (this.smoothedX > 0.84) gazeDirection = 'left';
        else if (this.smoothedY > 0.88) gazeDirection = 'down';
        else if (this.smoothedY < 0.10) gazeDirection = 'up';
      } else if (!headPose.isFrontal) {
        isOffScreen = true;
        gazeDirection = headPose.direction;
      }

      const glanceWindowThreshold = now - (this.repeatedGlanceWindowSec * 1000);
      this.glanceHistory = this.glanceHistory.filter(g => g.timestamp > glanceWindowThreshold);

      if (!isOffScreen) {
        if (this.currentGlance) {
          const glanceDuration = now - this.currentGlance.startTime;
          if (glanceDuration >= 600) {
            this.glanceHistory.push({
              direction: this.currentGlance.direction,
              timestamp: this.currentGlance.startTime,
              durationMs: glanceDuration
            });
          }
          this.currentGlance = null;
        }

        this.headTurnStartTime = null;
        this.hasLoggedHeadTurn = false;

        this.onStatusUpdate?.({
          isActive: true,
          hasPermissionError: false,
          faceCount: 1,
          isFocused: true,
          statusText: '🟢 Focused on Exam',
          gazeDirection: 'center'
        });
        return;
      }

      if (!this.currentGlance || this.currentGlance.direction !== gazeDirection) {
        this.currentGlance = {
          direction: gazeDirection,
          startTime: now,
          reported: false
        };
      }

      const currentGlanceDurationSec = (now - this.currentGlance.startTime) / 1000;

      const isExtremeBoxTurn = this.smoothedX < 0.14 || this.smoothedX > 0.86 || this.smoothedY > 0.88;
      const isExtremeHeadTurn = isExtremeBoxTurn || headPose.isSevereYaw;
      if (isExtremeHeadTurn) {
        if (!this.headTurnStartTime) this.headTurnStartTime = now;
        const headTurnDurationSec = (now - this.headTurnStartTime) / 1000;

        if (headTurnDurationSec >= this.lookAwayThresholdSec && !this.hasLoggedHeadTurn) {
          this.hasLoggedHeadTurn = true;
          this.onViolation?.('severe_head_turn_detected', `Student turned head away from screen (${gazeDirection}) for ${Math.round(headTurnDurationSec)}s`);
        }
      } else {
        this.headTurnStartTime = null;
      }

      const sameDirectionPastGlances = this.glanceHistory.filter(g => g.direction === gazeDirection);
      const totalGlancesInDirection = sameDirectionPastGlances.length + 1;

      if (
        totalGlancesInDirection >= this.repeatedGlanceThreshold &&
        currentGlanceDurationSec >= 1.2 &&
        !this.currentGlance.reported &&
        (now - this.lastReportedRepeatedGlanceTime > 15000)
      ) {
        this.currentGlance.reported = true;
        this.lastReportedRepeatedGlanceTime = now;
        this.onViolation?.(
          'repeated_offscreen_glance',
          `Repeated suspicious glances detected towards the ${gazeDirection} (${totalGlancesInDirection} times in ${this.repeatedGlanceWindowSec}s)`
        );
      }

      this.onStatusUpdate?.({
        isActive: true,
        hasPermissionError: false,
        faceCount: 1,
        isFocused: false,
        statusText: headPose.isOccluded
          ? `⚠️ Face Partially Occluded (${Math.round(currentGlanceDurationSec)}s)`
          : isExtremeHeadTurn || gazeDirection === 'down'
            ? `⚠️ Head Off-Center (${gazeDirection.toUpperCase()} ${Math.round(currentGlanceDurationSec)}s)`
            : `👀 Off-Center View (${gazeDirection})`,
        gazeDirection
      });
    } catch (err) {
      console.warn('Frame analysis error:', err);
    } finally {
      this._isProcessingFrame = false;
    }
  }

  /**
   * Computes global frame brightness, edge energy, luminance std-dev, and skin-pixel candidates
   * to detect blocked/covered lenses (finger, shutter, dark closed lid) before face tracking.
   */
  _analyzeFrameIntegrity(data, width, height) {
    let totalSampled = 0;
    let sumY = 0;
    let sumY2 = 0;
    let edgeSum = 0;
    let edgeCount = 0;
    let skinPixels = 0;
    let skinSumX = 0;
    let skinSumY = 0;
    let skinSumX2 = 0;
    let skinSumY2 = 0;
    let skinLumaSum = 0;
    let skinLumaSum2 = 0;
    let skinEdgeSum = 0;

    const GRID_X = 8;
    const GRID_Y = 6;
    const gridCount = new Int32Array(GRID_X * GRID_Y);
    const gridSumX = new Float64Array(GRID_X * GRID_Y);
    const gridSumY = new Float64Array(GRID_X * GRID_Y);
    const gridLuma = new Float64Array(GRID_X * GRID_Y);
    const gridLuma2 = new Float64Array(GRID_X * GRID_Y);
    const gridEdge = new Float64Array(GRID_X * GRID_Y);

    // Sample every 2nd pixel horizontally and vertically (~4800 pixels for 160x120)
    for (let py = 0; py < height; py += 2) {
      let prevY = null;
      for (let px = 0; px < width; px += 2) {
        const idx = (py * width + px) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];

        const y = 0.299 * r + 0.587 * g + 0.114 * b;
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

        totalSampled++;
        sumY += y;
        sumY2 += y * y;

        let localDiff = 0;
        if (prevY !== null) {
          localDiff = Math.abs(y - prevY);
          edgeSum += localDiff;
          edgeCount++;
        }
        prevY = y;

        // Require natural brightness (>30), RGB skin warmth (excluding neutral gray/taupe walls),
        // and calibrated YCbCr skin band
        const rgbWarm = r >= g - 3 && r > b + 12;
        const isSkin = y > 30 && rgbWarm && cb >= 74 && cb <= 134 && cr >= 127 && cr <= 178;

        if (isSkin) {
          skinPixels++;
          skinSumX += px;
          skinSumY += py;
          skinSumX2 += px * px;
          skinSumY2 += py * py;
          skinLumaSum += y;
          skinLumaSum2 += y * y;
          skinEdgeSum += localDiff;

          const gx = Math.min(GRID_X - 1, Math.floor((px / width) * GRID_X));
          const gy = Math.min(GRID_Y - 1, Math.floor((py / height) * GRID_Y));
          const cellIdx = gy * GRID_X + gx;
          gridCount[cellIdx]++;
          gridSumX[cellIdx] += px;
          gridSumY[cellIdx] += py;
          gridLuma[cellIdx] += y;
          gridLuma2[cellIdx] += y * y;
          gridEdge[cellIdx] += localDiff;
        }
      }
    }

    const meanY = totalSampled > 0 ? sumY / totalSampled : 0;
    const variance = totalSampled > 0 ? Math.max(0, sumY2 / totalSampled - meanY * meanY) : 0;
    const lumaStdDev = Math.sqrt(variance);
    const edgeEnergy = edgeCount > 0 ? edgeSum / edgeCount : 0;
    const skinRatio = totalSampled > 0 ? skinPixels / totalSampled : 0;

    let isObstructed = false;
    let reason = '';

    if (meanY < 26 && edgeEnergy < 4.5) {
      isObstructed = true;
      reason = 'Camera feed is too dark or covered (finger/shutter/lid).';
    } else if (lumaStdDev < 15 && edgeEnergy < 3.5) {
      isObstructed = true;
      reason = 'Camera image is out-of-focus or featureless (lens likely covered or blocked).';
    } else if (skinRatio > 0.55 && lumaStdDev < 28 && edgeEnergy < 6.5) {
      isObstructed = true;
      reason = 'Camera lens appears covered by a finger or close-range skin obstruction.';
    }

    return {
      width,
      height,
      totalSampled,
      meanY,
      lumaStdDev,
      edgeEnergy,
      skinPixels,
      skinRatio,
      skinSumX,
      skinSumY,
      skinSumX2,
      skinSumY2,
      skinLumaSum,
      skinLumaSum2,
      skinEdgeSum,
      gridX: GRID_X,
      gridY: GRID_Y,
      gridCount,
      gridSumX,
      gridSumY,
      gridLuma,
      gridLuma2,
      gridEdge,
      isObstructed,
      reason
    };
  }

  /**
   * Evaluates 6 facial landmarks (eyes, nose, mouth, ears) to catch sideways head turns
   * or phone/hand partial face occlusions even when the head remains centered in frame.
   */
  _analyzeHeadPose(face, width = 160, height = 120) {
    const kp = face?.keypoints;
    if (!Array.isArray(kp) || kp.length < 4) {
      return { isFrontal: true, isSevereYaw: false, isOccluded: false, direction: 'center' };
    }

    const [rightEye, leftEye, nose, mouth, rightEar, leftEar] = kp;
    if (!rightEye || !leftEye || !nose || !mouth) {
      return { isFrontal: true, isSevereYaw: false, isOccluded: false, direction: 'center' };
    }

    const absEyeSpanX = Math.abs(leftEye.x - rightEye.x);
    const midEyeX = (rightEye.x + leftEye.x) / 2;
    const midEyeY = (rightEye.y + leftEye.y) / 2;
    const faceW = Math.max(0.05, (face.width || 30) / width);
    const faceH = Math.max(0.05, (face.height || 30) / height);

    const yawRatio = absEyeSpanX > 0.015 ? Math.abs(nose.x - midEyeX) / absEyeSpanX : 1.0;
    const eyeSpanCollapsed = absEyeSpanX / faceW < 0.16;
    const noseOutsideEyes = nose.x < Math.min(rightEye.x, leftEye.x) || nose.x > Math.max(rightEye.x, leftEye.x);
    const hasEarCross =
      Boolean(rightEar && rightEar.x > rightEye.x + 0.01) ||
      Boolean(leftEar && leftEar.x < leftEye.x - 0.01);

    const noseDropNorm = (nose.y - midEyeY) / faceH;
    const isLookingDown = noseDropNorm > 0.39;
    const isLookingUp = noseDropNorm < 0.08;

    const isTurnedSideways = yawRatio >= 0.42 || eyeSpanCollapsed || noseOutsideEyes || hasEarCross;
    const isSevereYaw = yawRatio >= 0.55 || eyeSpanCollapsed || noseOutsideEyes || hasEarCross || isLookingDown;

    if (!isTurnedSideways && !isLookingDown && !isLookingUp) {
      return { isFrontal: true, isSevereYaw: false, isOccluded: false, direction: 'center' };
    }

    let direction = 'offscreen';
    if (isTurnedSideways) {
      direction = nose.x < midEyeX ? 'right' : 'left';
    } else if (isLookingDown) {
      direction = 'down';
    } else if (isLookingUp) {
      direction = 'up';
    }

    return {
      isFrontal: false,
      isSevereYaw,
      isOccluded: hasEarCross && (face.score ?? 1) < 0.68,
      direction,
    };
  }

  /**
   * Filters overlapping, nested, or low-confidence ghost face detections (e.g. hand-near-face
   * or background crop enclosing the primary candidate) so a single candidate never triggers false multi-face alerts.
   */
  _deduplicateFaces(rawFaces) {
    if (!Array.isArray(rawFaces) || rawFaces.length <= 1) {
      return Array.isArray(rawFaces) ? rawFaces : [];
    }

    const sorted = rawFaces
      .filter((f) => f && f.width > 4 && f.height > 4)
      .sort((a, b) => (b.score ?? 1) - (a.score ?? 1));

    if (sorted.length <= 1) return sorted;

    const accepted = [sorted[0]];
    const primary = sorted[0];
    const primaryArea = Math.max(1, primary.width * primary.height);

    for (let i = 1; i < sorted.length; i++) {
      const candidate = sorted[i];
      const candScore = typeof candidate.score === 'number' ? candidate.score : 1;
      // Require strong confidence for additional faces (hands/arms/curtains score ~0.45-0.58)
      if (candScore < 0.65) continue;

      const candArea = Math.max(1, candidate.width * candidate.height);
      const areaRatio = candArea / primaryArea;
      // Ignore tiny background specks (<20% of primary face) or giant frame-wide boxes (>3.5x primary face)
      if (areaRatio < 0.2 || areaRatio > 3.5) continue;

      let overlapsExisting = false;
      for (const existing of accepted) {
        const ix = Math.max(0, Math.min(existing.x + existing.width, candidate.x + candidate.width) - Math.max(existing.x, candidate.x));
        const iy = Math.max(0, Math.min(existing.y + existing.height, candidate.y + candidate.height) - Math.max(existing.y, candidate.y));
        const interArea = ix * iy;
        const existingArea = Math.max(1, existing.width * existing.height);
        const containment = interArea / Math.min(existingArea, candArea);
        const iou = interArea / (existingArea + candArea - interArea);

        const exCx = existing.x + existing.width / 2;
        const exCy = existing.y + existing.height / 2;
        const cCx = candidate.x + candidate.width / 2;
        const cCy = candidate.y + candidate.height / 2;
        const centerDist = Math.hypot(exCx - cCx, exCy - cCy);
        const maxDim = Math.max(existing.width, existing.height, candidate.width, candidate.height);

        if (containment >= 0.35 || iou >= 0.25 || centerDist < maxDim * 0.45) {
          overlapsExisting = true;
          break;
        }
      }

      if (!overlapsExisting) {
        accepted.push(candidate);
      }
    }

    return accepted;
  }

  /**
   * Hardened fallback centroid tracker: finds the densest local facial skin cluster on an 8x6
   * spatial grid, verifies facial feature contrast (eyes/brows/shadows), and rejects empty flat walls.
   */
  _fallbackDetectFace(stats) {
    const {
      width,
      height,
      totalSampled,
      lumaStdDev = 0,
      skinPixels,
      skinRatio,
      gridX = 8,
      gridY = 6,
      gridCount,
      gridSumX,
      gridSumY,
      gridLuma,
      gridLuma2,
      gridEdge
    } = stats;

    // A visible face at normal desk distance has >=0.8% cohesive facial pixels; reject flat lens covers
    const minClusterPixels = Math.max(12, Math.floor((totalSampled || 4800) * 0.008));
    if (skinPixels < minClusterPixels || !gridCount || (skinRatio > 0.52 && lumaStdDev < 28)) {
      return [];
    }

    // Search the strongest 3x3 local cluster so distant warm walls on frame edges don't skew centroid/spread
    let bestCount = 0;
    let bestSumX = 0;
    let bestSumY = 0;
    let bestLuma = 0;
    let bestLuma2 = 0;
    let bestEdge = 0;

    for (let cy = 0; cy < gridY; cy++) {
      for (let cx = 0; cx < gridX; cx++) {
        let cCount = 0;
        let cSumX = 0;
        let cSumY = 0;
        let cLuma = 0;
        let cLuma2 = 0;
        let cEdge = 0;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= gridY) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= gridX) continue;
            const idx = ny * gridX + nx;
            cCount += gridCount[idx];
            cSumX += gridSumX[idx];
            cSumY += gridSumY[idx];
            cLuma += gridLuma[idx];
            cLuma2 += gridLuma2[idx];
            cEdge += gridEdge[idx];
          }
        }

        if (cCount > bestCount) {
          bestCount = cCount;
          bestSumX = cSumX;
          bestSumY = cSumY;
          bestLuma = cLuma;
          bestLuma2 = cLuma2;
          bestEdge = cEdge;
        }
      }
    }

    if (bestCount < minClusterPixels) {
      return [];
    }

    const clusterMeanY = bestLuma / bestCount;
    const clusterVar = Math.max(0, bestLuma2 / bestCount - clusterMeanY * clusterMeanY);
    const clusterStdDev = Math.sqrt(clusterVar);
    const clusterEdgeAvg = bestEdge / bestCount;

    // A real face has eyes/eyebrows/nose shadows creating contrast; empty walls/flat blur lack both
    if (clusterStdDev < 7.5 && clusterEdgeAvg < 2.0) {
      return [];
    }

    // Reject diffuse full-frame warm washes (wide background smears with low local density)
    if (skinRatio > 0.35 && clusterEdgeAvg < 4.0) {
      return [];
    }

    const avgX = bestSumX / bestCount;
    const avgY = bestSumY / bestCount;
    const estWidth = Math.min(width * 0.55, Math.max(26, Math.sqrt(bestCount) * 3.0));

    return [{
      x: Math.max(0, avgX - estWidth / 2),
      y: Math.max(0, avgY - estWidth / 2),
      width: estWidth,
      height: estWidth * 1.2
    }];
  }
}
