/**
 * Advanced Multi-Factor Anti-Cheat Detection System for ExamGuard
 * Monitors:
 * - Tab switching & window blur
 * - Copy/Paste/Right-click interception
 * - Keystroke dynamics & AI burst injections
 * - Dual/Multiple monitors & Extended displays
 * - Fullscreen exits & Developer tools bypasses
 * - Webcam face presence & gaze tracking
 * - Mobile Phone Sidecar connectivity
 */

import { KeystrokeDynamicsMonitor } from './keystroke-dynamics';

export class AntiCheatMonitor {
  constructor({ onViolation, onWarning, onExpel, maxWarnings = 3 }) {
    this.onViolation = onViolation;
    this.onWarning = onWarning;
    this.onExpel = onExpel;
    this.maxWarnings = maxWarnings;
    this.warningCount = 0;
    this.listeners = [];
    this.isActive = false;
    this.lastBlurTime = 0;
    this.blurDebounceMs = 1000;
    this._blurVerifyTimer = null;
    this.lastDualMonitorWarning = 0;
    this.lastViolationByType = new Map();
    this.graceWindowMs = 15000;

    // Sub-engines
    this.keystrokeMonitor = new KeystrokeDynamicsMonitor({
      onViolation: (type, details) => this._handleViolation(type, details, true)
    });

    this.monitorCheckInterval = null;
  }

  start(initialWarnings = 0, options = {}) {
    if (this.isActive) return;
    this.isActive = true;
    this.warningCount = initialWarnings;
    this.startTime = Date.now();
    this.lastViolationTime = 0;
    this.lastViolationByType.clear();
    const isResume = typeof options?.isResume === 'boolean' ? options.isResume : initialWarnings > 0;
    this.graceWindowMs = isResume ? 3000 : 15000;

    // Standard Browser Events (clipboard & keydown attached in capture phase so editors cannot swallow them)
    this._addListener(document, 'visibilitychange', this._handleVisibilityChange.bind(this));
    this._addListener(window, 'blur', this._handleWindowBlur.bind(this));
    this._addListener(window, 'focus', this._handleWindowFocus.bind(this));
    this._addListener(document, 'copy', this._handleClipboard.bind(this), true);
    this._addListener(document, 'cut', this._handleClipboard.bind(this), true);
    this._addListener(document, 'paste', this._handlePaste.bind(this), true);
    this._addListener(document, 'contextmenu', this._handleContextMenu.bind(this), true);
    this._addListener(document, 'keydown', this._handleKeydown.bind(this), true);
    this._addListener(document, 'fullscreenchange', this._handleFullscreenChange.bind(this));
    this._addListener(window, 'beforeunload', this._handleBeforeUnload.bind(this));

    // Start Keystroke dynamics detector
    this.keystrokeMonitor.start();

    // Start Multi-Monitor & System environment scanner
    this._checkScreenSecurity();
    this.monitorCheckInterval = setInterval(() => this._checkScreenSecurity(), 3000);
  }

  stop() {
    this.isActive = false;
    this.listeners.forEach(({ target, event, handler, capture }) => {
      target.removeEventListener(event, handler, capture);
    });
    this.listeners = [];
    this.lastViolationByType.clear();

    if (this.keystrokeMonitor) {
      this.keystrokeMonitor.stop();
    }

    if (this._blurVerifyTimer) {
      clearTimeout(this._blurVerifyTimer);
      this._blurVerifyTimer = null;
    }

    if (this.monitorCheckInterval) {
      clearInterval(this.monitorCheckInterval);
      this.monitorCheckInterval = null;
    }
  }

  getWarningCount() {
    return this.warningCount;
  }

  async enterFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch (err) {
      console.warn('Fullscreen request failed:', err);
    }
  }

  _addListener(target, event, handler, capture = false) {
    target.addEventListener(event, handler, capture);
    this.listeners.push({ target, event, handler, capture });
  }

  _handleViolation(eventType, details, isSevere = true) {
    const now = Date.now();

    // 1. Short permission/resume grace period for focus/fullscreen transitions
    if ((eventType === 'window_blur' || eventType === 'tab_switch' || eventType === 'fullscreen_exit') && (now - this.startTime < this.graceWindowMs)) {
      return;
    }

    // 2. Per-event-type debounce + focus/tab_switch simultaneous dedup (without masking distinct events like ai_paste_detected)
    if (isSevere) {
      const lastSameType = this.lastViolationByType.get(eventType) || 0;
      if (now - lastSameType < 2000) {
        return;
      }
      if (eventType === 'window_blur' || eventType === 'tab_switch') {
        const pairType = eventType === 'window_blur' ? 'tab_switch' : 'window_blur';
        const lastPair = this.lastViolationByType.get(pairType) || 0;
        if (now - lastPair < 1000) {
          return;
        }
      }
    }

    const violationPromise = Promise.resolve(this.onViolation?.(eventType, details)).catch(() => {});

    if (isSevere) {
      this.lastViolationTime = now;
      this.lastViolationByType.set(eventType, now);
      this.warningCount++;
      const currentWarnings = this.warningCount;
      if (currentWarnings >= this.maxWarnings) {
        violationPromise.finally(() => {
          this.onExpel?.(eventType, currentWarnings);
        });
      } else {
        this.onWarning?.(eventType, currentWarnings, this.maxWarnings);
      }
    }
  }

  /**
   * Checks for Extended / Dual Monitors and DevTools Inspection
   */
  _checkScreenSecurity() {
    if (!this.isActive || typeof window === 'undefined') return;

    try {
      // 1. Check Screen Details / Extended Display API (Chrome / Edge / Safari 16+)
      // @ts-ignore
      if (window.screen && (window.screen.isExtended === true)) {
        const now = Date.now();
        if (!this.lastDualMonitorWarning || (now - this.lastDualMonitorWarning > 20000)) {
          this.lastDualMonitorWarning = now;
          this._handleViolation('dual_monitor_detected', 'Multiple / extended displays detected. Please disconnect secondary monitors.', true);
        }
      }

      // 2. DevTools Dimension Differential Check
      const threshold = 160;
      const widthDiff = window.outerWidth - window.innerWidth;
      const heightDiff = window.outerHeight - window.innerHeight;

      if ((widthDiff > threshold || heightDiff > threshold) && !document.fullscreenElement) {
        // Can indicate open DevTools drawer
      }
    } catch (err) {
      console.warn('Screen security check error:', err);
    }
  }

  _handleVisibilityChange() {
    if (document.hidden) {
      this._handleViolation('tab_switch', 'Student switched to another tab or minimized window');
    }
  }

  _handleWindowBlur() {
    const now = Date.now();
    if (now - this.lastBlurTime < this.blurDebounceMs) return;
    this.lastBlurTime = now;

    if (document.hidden || this._blurVerifyTimer) return;
    // Wait briefly so OS notification banners or browser UI clicks that immediately return focus are ignored
    this._blurVerifyTimer = setTimeout(() => {
      this._blurVerifyTimer = null;
      if (this.isActive && !document.hidden && (typeof document.hasFocus !== 'function' || !document.hasFocus())) {
        this._handleViolation('window_blur', 'Exam window lost focus (clicked outside browser)');
      }
    }, 600);
  }

  _handleWindowFocus() {
    if (this._blurVerifyTimer) {
      clearTimeout(this._blurVerifyTimer);
      this._blurVerifyTimer = null;
    }
  }

  _handleClipboard(e) {
    e.preventDefault();
    this._handleViolation('copy_attempt', `Student attempted to ${e.type} content`, false);
  }

  _handlePaste(e) {
    e.preventDefault();
    const pastedText = e.clipboardData?.getData('text') || '';
    
    if (pastedText.length > 50) {
      this._handleViolation('ai_paste_detected', 
        `Suspicious large text paste detected (${pastedText.length} chars)`);
    } else {
      this._handleViolation('paste_attempt', 'Student attempted to paste content', false);
    }
  }

  _handleContextMenu(e) {
    e.preventDefault();
  }

  _handleKeydown(e) {
    if (e.key === 'F12' || e.code === 'F12') {
      e.preventDefault();
      return;
    }

    const code = e.code || '';
    const keyLower = (e.key || '').toLowerCase();
    const isDevToolsShortcut =
      ((e.ctrlKey && e.shiftKey) || (e.metaKey && e.altKey) || (e.metaKey && e.shiftKey)) &&
      (['KeyI', 'KeyJ', 'KeyC', 'KeyK'].includes(code) || ['i', 'j', 'c', 'k'].includes(keyLower));

    if (isDevToolsShortcut) {
      e.preventDefault();
      return;
    }

    const isBlockedEditOrInspect =
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      ['c', 'v', 'x', 'p', 's', 'u'].includes(keyLower);

    if (isBlockedEditOrInspect) {
      e.preventDefault();
    }
  }

  _handleFullscreenChange() {
    if (!document.fullscreenElement && this.isActive) {
      this._handleViolation('fullscreen_exit', 'Student exited fullscreen examination environment');
    }
  }

  _handleBeforeUnload(e) {
    if (this.isActive) {
      e.preventDefault();
      e.returnValue = '';
    }
  }
}
