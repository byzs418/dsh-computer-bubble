/**
 * Client half of the computer-operation progress bubble.
 * Registered into the frame-wide `shell.overlay` slot, so it stays above
 * columns and scroll containers without covering the whole window.
 */
window.__ModuleLoader__.load({
  id: 'dsh-computer-bubble',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      useCallback,
      useEffect,
      useRef,
      useState,
      useSyncExternalStore,
    } = React

    const API = '/api/computer-progress-bubble'
    const STORAGE_KEY = 'dsh.computer-bubble.v1'
    const DEFAULT_RIGHT = 22
    const DEFAULT_BOTTOM = 360
    const MAX_MESSAGE = 160
    const MAX_NEXT = 100

    const PHASE = {
      working: { label: '正在做' },
      waiting: { label: '等你一下' },
      done: { label: '完成啦' },
      error: { label: '遇到问题' },
      paused: { label: '先到这里' },
      idle: { label: '待命' },
    }

    const CSS = `
.cpb-root {
  position: fixed;
  z-index: 80;
  width: min(360px, calc(100vw - 16px));
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  pointer-events: none;
  isolation: isolate;
  --cpb-status: var(--dsw-alias-brand-primary);
}
.cpb-root.phase-waiting { --cpb-status: var(--dsw-alias-state-warn-primary); }
.cpb-root.phase-done { --cpb-status: var(--dsw-alias-state-success-primary); }
.cpb-root.phase-error { --cpb-status: var(--dsw-alias-state-error-primary); }
.cpb-root.phase-paused { --cpb-status: var(--dsw-alias-label-secondary); }
.cpb-root.is-offline { --cpb-status: var(--dsw-alias-state-warn-primary); }
.cpb-root.is-permission { z-index: 2147482000; }
.cpb-root.is-collapsed { width: auto; max-width: calc(100vw - 16px); }
.cpb-root *, .cpb-root *::before, .cpb-root *::after { box-sizing: border-box; }
.cpb-root button { font: inherit; color: inherit; }
.cpb-card {
  pointer-events: auto;
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: calc(100vh - 16px);
  max-height: calc(100dvh - 16px);
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 19px;
  background: var(--dsw-alias-bg-overlay);
  box-shadow:
    0 18px 48px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent),
    0 2px 9px color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  animation: cpb-enter 180ms ease-out both;
}
.cpb-card.is-offline .cpb-feed { opacity: 0.6; }
.cpb-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 10px 8px 12px;
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.cpb-grip {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 10px;
  height: 22px;
  color: var(--dsw-alias-label-secondary);
  opacity: 0.7;
}
.cpb-head:active { cursor: grabbing; }
.cpb-logo {
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, transparent);
}
.cpb-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1 1 auto;
  min-width: 0;
}
.cpb-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.01em;
}
.cpb-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 650;
  color: var(--cpb-status);
  background: color-mix(in srgb, var(--cpb-status) 13%, transparent);
}
.cpb-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--cpb-status);
}
.phase-working .cpb-dot { animation: cpb-pulse 1.7s ease-in-out infinite; }
.cpb-icon-btn {
  appearance: none;
  width: 32px;
  height: 32px;
  padding: 0;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--dsw-alias-label-secondary) !important;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}
.cpb-icon-btn:hover {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary) !important;
}
.cpb-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 0 12px 12px;
}
.cpb-feed {
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex: 0 1 auto;
  min-height: 0;
  max-height: min(42vh, 300px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--dsw-alias-border-l2) transparent;
}
.cpb-feed::-webkit-scrollbar { width: 5px; }
.cpb-feed::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: var(--dsw-alias-border-l2);
}
.cpb-bubble {
  margin: 0;
  padding: 9px 11px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 15px 15px 15px 5px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.cpb-bubble.is-old {
  padding: 6px 10px;
  opacity: 0.82;
}
.cpb-bubble.is-current {
  border-color: color-mix(in srgb, var(--cpb-status) 34%, var(--dsw-alias-border-l1));
  background: color-mix(in srgb, var(--cpb-status) 6%, var(--dsw-alias-bg-layer-1));
}
.cpb-text {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.55;
}
.cpb-bubble.is-old .cpb-text { font-size: 12px; line-height: 1.5; }
.cpb-activity {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 7px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.cpb-bounce {
  display: inline-flex;
  gap: 2px;
  flex: 0 0 auto;
  padding-top: 5px;
}
.cpb-bounce span {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--cpb-status);
  animation: cpb-bounce 1.15s ease-in-out infinite;
}
.cpb-bounce span:nth-child(2) { animation-delay: 140ms; }
.cpb-bounce span:nth-child(3) { animation-delay: 280ms; }
.cpb-next {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 8px;
  padding: 6px 8px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--cpb-status) 9%, transparent);
  font-size: 12px;
  line-height: 1.45;
}
.cpb-next-label {
  flex: 0 0 auto;
  font-weight: 650;
  color: var(--cpb-status);
  white-space: nowrap;
}
.cpb-next-text { min-width: 0; overflow-wrap: anywhere; }
.cpb-permission {
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex: 0 0 auto;
  padding: 10px 11px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, var(--dsw-alias-border-l1));
  border-radius: 14px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, var(--dsw-alias-bg-layer-1));
}
.cpb-permission-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 650;
  color: var(--dsw-alias-state-warn-primary);
}
.cpb-permission-msg {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-primary);
}
.cpb-permission-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 1px;
}
.cpb-btn {
  appearance: none;
  min-height: 36px;
  padding: 7px 12px;
  border: 1px solid transparent;
  border-radius: 9px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition: filter 140ms ease, opacity 140ms ease;
}
.cpb-btn:hover:not(:disabled) { filter: brightness(1.06); }
.cpb-btn:disabled { cursor: default; opacity: 0.58; }
.cpb-btn-primary {
  flex: 1 1 auto;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary));
  color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base)) !important;
  border-color: transparent;
}
.cpb-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); filter: none; }
.cpb-btn-secondary {
  background: transparent;
  color: var(--dsw-alias-label-primary) !important;
  border-color: var(--dsw-alias-border-l2);
}
.cpb-btn-secondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); filter: none; }
.cpb-permission-note,
.cpb-permission-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.cpb-connection {
  flex: 0 0 auto;
  margin: 0 12px 9px;
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 36%, var(--dsw-alias-border-l1));
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent);
  color: var(--dsw-alias-state-warn-primary);
  font-size: 12px;
  line-height: 1.4;
}
.cpb-feedback {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--dsw-alias-state-error-primary);
}
.cpb-discussion {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 0 0 auto;
  padding-top: 9px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.cpb-discussion-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 650;
  color: var(--dsw-alias-label-primary);
}
.cpb-discussion-pending {
  font-size: 11px;
  font-weight: 500;
  color: var(--dsw-alias-state-warn-primary);
  white-space: nowrap;
}
.cpb-discussion-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 116px;
  overflow-y: auto;
  padding-right: 2px;
}
.cpb-discussion-msg {
  max-width: 92%;
  margin: 0;
  padding: 6px 9px;
  border-radius: 10px;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.cpb-discussion-msg.is-user {
  align-self: flex-end;
  color: var(--dsw-alias-label-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, transparent);
}
.cpb-discussion-msg.is-assistant {
  align-self: flex-start;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
}
.cpb-discussion-form {
  display: flex;
  align-items: flex-end;
  gap: 6px;
}
.cpb-discussion-input {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 34px;
  max-height: 92px;
  padding: 7px 9px;
  resize: vertical;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 9px;
  outline: none;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 1.45;
}
.cpb-discussion-input:focus {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent);
}
.cpb-discussion-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: 0.8; }
.cpb-discussion-send { flex: 0 0 auto; min-height: 34px; }
.cpb-discussion-error {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--dsw-alias-state-error-primary);
}
.cpb-usage {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 0 0 auto;
  padding: 10px 11px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 13px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 82%, transparent);
}
.cpb-usage-compact {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 7px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 82%, transparent);
  color: var(--dsw-alias-label-primary) !important;
  cursor: pointer;
  text-align: left;
  transition: border-color 140ms ease, background 140ms ease;
}
.cpb-usage-compact:hover {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 36%, var(--dsw-alias-border-l1));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent);
}
.cpb-usage-compact.is-low {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 48%, var(--dsw-alias-border-l1));
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, var(--dsw-alias-bg-layer-1));
}
.cpb-usage-compact-title {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 650;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
}
.cpb-usage-compact-summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
}
.cpb-usage-compact-summary.is-low { color: var(--dsw-alias-state-warn-primary); }
.cpb-usage-compact-chevron {
  flex: 0 0 auto;
  font-size: 15px;
  line-height: 1;
  color: var(--dsw-alias-label-secondary);
}
.cpb-usage.is-low {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 48%, var(--dsw-alias-border-l1));
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, var(--dsw-alias-bg-layer-1));
}
.cpb-usage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cpb-usage-title {
  font-size: 12px;
  font-weight: 650;
  color: var(--dsw-alias-label-primary);
}
.cpb-usage-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: 0 0 auto;
}
.cpb-usage-btn {
  appearance: none;
  border: 0;
  min-height: 22px;
  padding: 3px 6px;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary) !important;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.cpb-usage-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary) !important;
}
.cpb-usage-btn:disabled { opacity: 0.5; cursor: default; }
.cpb-usage-main {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 7px;
  line-height: 1.35;
}
.cpb-usage-tag {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.cpb-usage-total {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
}
.cpb-usage-empty { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.cpb-usage-detail {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.cpb-usage-detail b { font-weight: 600; color: var(--dsw-alias-label-primary); }
.cpb-usage-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
  opacity: 0.9;
}
.cpb-usage-balance {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 3px 8px;
  padding-top: 6px;
  border-top: 1px dashed var(--dsw-alias-border-l1);
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.cpb-usage-balance.is-low { color: var(--dsw-alias-state-warn-primary); }
.cpb-usage-low {
  font-weight: 650;
  color: var(--dsw-alias-state-warn-primary);
  white-space: nowrap;
}
.cpb-usage-error {
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--dsw-alias-state-error-primary);
}
.cpb-usage-history {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 132px;
  overflow-y: auto;
  padding: 0 2px 0 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
  padding-top: 6px;
}
.cpb-usage-record {
  flex: 0 0 auto;
  padding: 6px 8px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 75%, transparent);
  font-size: 11px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}
.cpb-usage-record-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.cpb-usage-record-detail { overflow-wrap: anywhere; }
.cpb-pill {
  pointer-events: auto;
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(320px, calc(100vw - 16px));
  min-height: 42px;
  padding: 6px 13px 6px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-overlay);
  color: var(--dsw-alias-label-primary) !important;
  box-shadow:
    0 10px 28px color-mix(in srgb, var(--dsw-alias-label-primary) 17%, transparent),
    0 2px 7px color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  cursor: pointer;
  text-align: left;
  animation: cpb-enter 160ms ease-out both;
  transition: transform 140ms ease, border-color 140ms ease;
}
.cpb-pill:hover {
  transform: translateY(-1px);
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, var(--dsw-alias-border-l2));
}
.cpb-pill-chip {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 650;
  color: var(--cpb-status);
  white-space: nowrap;
}
.cpb-pill-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 550;
}
.cpb-pill-text.is-low { color: var(--dsw-alias-state-warn-primary); }
.cpb-root button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
@keyframes cpb-enter {
  from { opacity: 0; transform: translateY(6px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes cpb-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}
@keyframes cpb-bounce {
  0%, 60%, 100% { opacity: 0.35; transform: translateY(0); }
  30% { opacity: 1; transform: translateY(-2px); }
}
@media (prefers-reduced-motion: reduce) {
  .cpb-card, .cpb-pill, .cpb-dot, .cpb-bounce span { animation: none !important; }
  .cpb-btn, .cpb-icon-btn, .cpb-pill { transition: none !important; }
}
`

    function clean(value, max) {
      const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
      if (text.length <= max) return text
      return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`
    }

    function clamp(value, min, max) {
      return Math.max(min, Math.min(max, value))
    }

    function formatTokens(value) {
      const number = Number(value)
      if (!Number.isFinite(number) || number <= 0) return '0'
      const trim = text => text.replace(/\.0+$|(\.\d*?[1-9])0+$/, '$1')
      if (number >= 1_000_000) return `${trim((number / 1_000_000).toFixed(2))}M`
      if (number >= 1_000) {
        const thousands = number / 1_000
        return `${trim(thousands >= 100 ? thousands.toFixed(0) : thousands.toFixed(1))}k`
      }
      return String(Math.round(number))
    }

    function formatClock(timestamp) {
      const value = Number(timestamp)
      if (!Number.isFinite(value) || value <= 0) return ''
      try {
        return new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
      } catch {
        return ''
      }
    }

    function loadPrefs() {
      const fallback = { collapsed: false, x: null, y: null, usageExpanded: false }
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (!raw) return fallback
        const parsed = JSON.parse(raw)
        return {
          collapsed: parsed?.collapsed === true,
          x: Number.isFinite(parsed?.x) ? parsed.x : null,
          y: Number.isFinite(parsed?.y) ? parsed.y : null,
          usageExpanded: parsed?.usageExpanded === true,
        }
      } catch {
        return fallback
      }
    }

    function savePrefs(prefs) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
      } catch {
        // Position persistence is optional.
      }
    }

    function cjkReason(approval, fallback) {
      const display = approval?.displayReason
      if (display && typeof display === 'object') {
        for (const key of ['zh-CN', 'zh-Hans', 'zh']) {
          const candidate = display[key]
          if (typeof candidate === 'string' && candidate.trim()) return clean(candidate, MAX_MESSAGE)
        }
        for (const [key, candidate] of Object.entries(display)) {
          if (key.startsWith('zh') && typeof candidate === 'string' && candidate.trim()) {
            return clean(candidate, MAX_MESSAGE)
          }
        }
      }
      const raw = clean(approval?.reason, MAX_MESSAGE)
      if (raw && /[\u3400-\u9fff]/u.test(raw)) return raw
      if (fallback) return clean(fallback, MAX_MESSAGE)
      const generic = String(approval?.toolName || '').includes('cua')
        ? '我需要操作电脑的权限，才能继续这一步。'
        : '这一步需要你的允许，才能继续。'
      const rawDetail = clean(approval?.reason, 72)
      return rawDetail ? clean(`${generic}（原说明：${rawDetail}）`, MAX_MESSAGE) : generic
    }

    const BubbleIcon = () => h('svg', {
      width: 18,
      height: 18,
      viewBox: '0 0 24 24',
      fill: 'none',
      'aria-hidden': true,
    },
    h('path', {
      d: 'M5.2 4.8h13.6A2.7 2.7 0 0 1 21.5 7.5v7.2a2.7 2.7 0 0 1-2.7 2.7h-5.5l-4.8 3.3v-3.3H5.2a2.7 2.7 0 0 1-2.7-2.7V7.5a2.7 2.7 0 0 1 2.7-2.7Z',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinejoin: 'round',
    }),
    h('circle', { cx: 8, cy: 11, r: 1.15, fill: 'currentColor' }),
    h('circle', { cx: 12, cy: 11, r: 1.15, fill: 'currentColor' }),
    h('circle', { cx: 16, cy: 11, r: 1.15, fill: 'currentColor' }))

    const CollapseIcon = () => h('svg', {
      width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true,
    }, h('path', {
      d: 'M6 12h12', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round',
    }))

    const ResetIcon = () => h('svg', {
      width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true,
    }, h('path', {
      d: 'M5 8.5V4.8m0 0h3.7M5 4.8l2.7 2.6a7 7 0 1 1-1.3 8.1',
      stroke: 'currentColor',
      strokeWidth: 1.8,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))

    const GripIcon = () => h('svg', {
      width: 8, height: 16, viewBox: '0 0 8 16', fill: 'currentColor', 'aria-hidden': true,
    },
    h('circle', { cx: 2, cy: 3, r: 1 }),
    h('circle', { cx: 6, cy: 3, r: 1 }),
    h('circle', { cx: 2, cy: 8, r: 1 }),
    h('circle', { cx: 6, cy: 8, r: 1 }),
    h('circle', { cx: 2, cy: 13, r: 1 }),
    h('circle', { cx: 6, cy: 13, r: 1 }))

    const LockIcon = () => h('svg', {
      width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true,
    },
    h('rect', { x: 5, y: 10, width: 14, height: 10, rx: 2.4, stroke: 'currentColor', strokeWidth: 1.8 }),
    h('path', { d: 'M8.5 10V7.5a3.5 3.5 0 0 1 7 0V10', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }))

    function createPendingStore(ctx) {
      let snapshot = []
      const listeners = new Set()
      const uiSession = typeof ctx.get === 'function'
        ? ctx.get('uiSession')
        : ctx.uiSession

      const refresh = () => {
        let next = []
        try {
          const source = uiSession?.pendingInteractions
          const map = typeof source?.getSnapshot === 'function' ? source.getSnapshot() : undefined
          if (map && typeof map.values === 'function') {
            for (const item of map.values()) {
              if (item && item.kind === 'approval' && typeof item.answer === 'function') next.push(item)
            }
          }
        } catch {
          next = []
        }
        const changed = next.length !== snapshot.length || next.some((item, index) => item !== snapshot[index])
        if (!changed) return
        snapshot = next
        for (const listener of [...listeners]) {
          try { listener() } catch { /* keep notifying other subscribers */ }
        }
      }

      const source = uiSession?.pendingInteractions
      if (source && typeof source.subscribe === 'function') {
        ctx.effect(() => {
          const dispose = source.subscribe(refresh)
          refresh()
          return dispose
        }, 'computer-bubble: pending approvals')
      }

      return {
        get: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
    }

    function Bubble({ pendingStore }) {
      const [data, setData] = useState(null)
      const [offline, setOffline] = useState(false)
      const [prefs, setPrefs] = useState(loadPrefs)
      const [busyKey, setBusyKey] = useState('')
      const [busyDecision, setBusyDecision] = useState('')
      const [feedback, setFeedback] = useState('')
      const [draft, setDraft] = useState('')
      const [sending, setSending] = useState(false)
      const [discussError, setDiscussError] = useState('')
      const [usageOpen, setUsageOpen] = useState(false)
      const [balanceBusy, setBalanceBusy] = useState(false)
      const [balanceError, setBalanceError] = useState('')
      const rootRef = useRef(null)
      const feedRef = useRef(null)
      const stickRef = useRef(true)
      const dragRef = useRef(null)
      const lastPayloadRef = useRef('')
      const decisionInFlightRef = useRef(new Set())
      const decisionProcessedRef = useRef(new Set())
      const previous = useRef({ visible: false, phase: 'idle', sessionId: null })
      const pending = useSyncExternalStore(pendingStore.subscribe, pendingStore.get, pendingStore.get)

      const patchPrefs = useCallback(nextPatch => {
        setPrefs(current => {
          const next = { ...current, ...nextPatch }
          savePrefs(next)
          return next
        })
      }, [])

      useEffect(() => {
        let stopped = false
        let running = false
        let failures = 0
        let timer
        const load = async () => {
          if (stopped || running) return
          running = true
          const controller = new AbortController()
          const timeout = window.setTimeout(() => controller.abort(), 3500)
          try {
            const response = await fetch(`${API}/state`, {
              cache: 'no-store',
              credentials: 'same-origin',
              signal: controller.signal,
            })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const text = await response.text()
            if (stopped) return
            setOffline(false)
            failures = 0
            if (text !== lastPayloadRef.current) {
              try {
                const parsed = JSON.parse(text)
                lastPayloadRef.current = text
                setData(parsed)
              } catch { /* malformed response: retry on a later poll */ }
            }
          } catch {
            if (stopped) return
            failures += 1
            if (failures >= 2) setOffline(true)
          } finally {
            window.clearTimeout(timeout)
            running = false
            if (!stopped) {
              timer = window.setTimeout(load, document.visibilityState === 'hidden' ? 2000 : 700)
            }
          }
        }
        const wake = () => {
          if (stopped) return
          window.clearTimeout(timer)
          void load()
        }
        void load()
        window.addEventListener('focus', wake)
        document.addEventListener('visibilitychange', wake)
        return () => {
          stopped = true
          window.clearTimeout(timer)
          window.removeEventListener('focus', wake)
          document.removeEventListener('visibilitychange', wake)
        }
      }, [])

      useEffect(() => {
        if (typeof window.EventSource !== 'function') return
        let source
        try {
          source = new window.EventSource(`${API}/events`)
        } catch {
          return
        }
        const onState = event => {
          try {
            const parsed = JSON.parse(event.data)
            lastPayloadRef.current = JSON.stringify(parsed)
            setData(parsed)
            setOffline(false)
          } catch { /* keep the polling fallback in charge */ }
        }
        source.addEventListener('message', onState)
        return () => source.close()
      }, [])

      const active = data?.active ?? null
      const activePhase = active?.phase ?? 'idle'
      const activeSeq = active?.seq ?? 0
      const activeSession = active?.sessionId ?? null

      useEffect(() => {
        const before = previous.current
        if (active) {
          const newTask = activePhase === 'working'
            && (!before.visible || ['done', 'error', 'paused'].includes(before.phase)
              || (before.sessionId !== null && activeSession !== null && before.sessionId !== activeSession))
          if (newTask && prefs.collapsed) {
            setPrefs(current => {
              if (!current.collapsed) return current
              const next = { ...current, collapsed: false }
              savePrefs(next)
              return next
            })
          }
          previous.current = { visible: true, phase: activePhase, sessionId: activeSession }
        } else {
          previous.current = { visible: false, phase: 'idle', sessionId: null }
        }
      }, [active, activePhase, activeSession, prefs.collapsed])

      useEffect(() => {
        if (!active || prefs.collapsed) return
        const node = feedRef.current
        if (node && stickRef.current) node.scrollTop = node.scrollHeight
      }, [data?.seq, activeSeq, prefs.collapsed])

      const permissions = Array.isArray(data?.permissions) ? data.permissions : []
      const hostPermission = permissions.find(item => item.sessionId === activeSession)
        || permissions.find(item => !item.sessionId && !activeSession)
        || null
      const pendingApproval = activeSession !== null
        ? pending.find(item => item.sessionId === activeSession)
        : pending[0]
      const approval = pendingApproval && pendingApproval.answerable !== false ? pendingApproval : null

      useEffect(() => {
        setBusyKey('')
        setBusyDecision('')
        setFeedback('')
      }, [pendingApproval?.key])

      useEffect(() => {
        if (!busyKey) return
        const timer = window.setTimeout(() => {
          setBusyKey('')
          setBusyDecision('')
          setFeedback('还没收到确认结果，可以再点一次，或者用屏幕上弹出的提示。')
        }, 8000)
        return () => window.clearTimeout(timer)
      }, [busyKey])

      const approvalKey = pendingApproval?.key || ''

      const answerApproval = useCallback(async decision => {
        if (!pendingApproval || !approvalKey || busyKey) return
        if (pendingApproval.answerable === false) {
          setFeedback('这个确认已经过期了。')
          return
        }
        setBusyKey(approvalKey)
        setBusyDecision(decision)
        setFeedback('')
        try {
          await pendingApproval.answer(decision)
        } catch {
          setBusyKey('')
          setBusyDecision('')
          setFeedback('刚才没点上，请再试一次。')
        }
      }, [pendingApproval, approvalKey, busyKey])

      useEffect(() => {
        const decisions = Array.isArray(data?.decisions) ? data.decisions : []
        if (decisions.length === 0) return
        const acknowledge = (id, outcome) => {
          decisionProcessedRef.current.add(id)
          decisionInFlightRef.current.delete(id)
          void fetch(`${API}/decision-ack`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [id], outcome }),
          }).catch(() => {})
        }
        for (const item of decisions) {
          const id = String(item?.id || '')
          if (!id || decisionProcessedRef.current.has(id) || decisionInFlightRef.current.has(id)) continue
          // Never fall back to another pending request in the same session. Only
          // a unique, exact match (callId, or toolName when no callId exists) may
          // receive this native-window decision.
          const matches = item.callId
            ? pending.filter(candidate => candidate.sessionId === item.sessionId
              && String(candidate.callId || '') === String(item.callId))
            : pending.filter(candidate => candidate.sessionId === item.sessionId
              && candidate.toolName === item.toolName)
          if (matches.length === 0) {
            if (Date.now() - Number(item.at || 0) > 4000) acknowledge(id, 'stale')
            continue
          }
          if (matches.length > 1) {
            acknowledge(id, 'stale')
            continue
          }
          const match = matches[0]
          if (match.answerable === false) {
            acknowledge(id, 'stale')
            continue
          }
          decisionInFlightRef.current.add(id)
          const answer = item.decision === 'allowed-once' ? 'allowed-once' : 'rejected'
          Promise.resolve(match.answer(answer)).then(() => {
            acknowledge(id, 'applied')
          }, () => {
            decisionInFlightRef.current.delete(id)
          })
        }
      }, [data?.decisions, pending])

      const sendDiscussion = useCallback(async () => {
        const text = draft.trim()
        if (!text || sending) return
        setSending(true)
        setDiscussError('')
        try {
          const response = await fetch(`${API}/discuss`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
          })
          const result = await response.json().catch(() => ({}))
          if (!response.ok || result.ok === false) throw new Error(result.error || '没发出去，请稍后再试。')
          setDraft('')
        } catch (error) {
          setDiscussError(String(error?.message || '没发出去，请稍后再试。'))
        } finally {
          setSending(false)
        }
      }, [draft, sending])

      const refreshBalance = useCallback(async () => {
        if (balanceBusy) return
        setBalanceBusy(true)
        setBalanceError('')
        try {
          const response = await fetch(`${API}/balance/refresh`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
          const result = await response.json().catch(() => ({}))
          if (!response.ok || result.ok === false) throw new Error(result.error || '余额刷新没发出去，请稍后再试。')
        } catch (error) {
          setBalanceError(String(error?.message || '余额刷新没发出去，请稍后再试。'))
        } finally {
          setBalanceBusy(false)
        }
      }, [balanceBusy])

      const clampPosition = useCallback(() => {
        setPrefs(current => {
          if (dragRef.current) return current
          if (!Number.isFinite(current.x) || !Number.isFinite(current.y)) return current
          const rect = rootRef.current?.getBoundingClientRect()
          const width = Math.min(rect?.width || 360, Math.max(80, window.innerWidth - 16))
          const height = Math.min(rect?.height || 80, Math.max(48, window.innerHeight - 16))
          const x = clamp(current.x, 8, Math.max(8, window.innerWidth - width - 8))
          const y = clamp(current.y, 8, Math.max(8, window.innerHeight - height - 8))
          if (x === current.x && y === current.y) return current
          const next = { ...current, x, y }
          savePrefs(next)
          return next
        })
      }, [])

      useEffect(() => {
        const onResize = () => clampPosition()
        window.addEventListener('resize', onResize)
        clampPosition()
        return () => window.removeEventListener('resize', onResize)
      }, [clampPosition, prefs.collapsed])

      useEffect(() => {
        if (!active) return
        const frame = window.requestAnimationFrame(() => clampPosition())
        return () => window.cancelAnimationFrame(frame)
      }, [
        clampPosition,
        activeSeq,
        activePhase,
        data?.seq,
        pendingApproval?.key,
        prefs.collapsed,
        prefs.usageExpanded,
        usageOpen,
        balanceBusy,
        balanceError,
        data?.usage?.updatedAt,
        data?.balance?.checkedAt,
        data?.balance?.status,
      ])

      const onHeadPointerDown = useCallback(event => {
        if (event.button !== 0) return
        if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) return
        const rect = rootRef.current?.getBoundingClientRect()
        if (!rect) return
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          left: rect.left,
          top: rect.top,
          x: rect.left,
          y: rect.top,
          moved: false,
        }
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* optional */ }
      }, [])

      const onHeadPointerMove = useCallback(event => {
        const activeDrag = dragRef.current
        const element = rootRef.current
        if (!activeDrag || !element) return
        const width = Math.min(element.offsetWidth || 360, Math.max(80, window.innerWidth - 16))
        const height = Math.min(element.offsetHeight || 80, Math.max(48, window.innerHeight - 16))
        const maxX = Math.max(8, window.innerWidth - width - 8)
        const maxY = Math.max(8, window.innerHeight - height - 8)
        const x = clamp(activeDrag.left + event.clientX - activeDrag.startX, 8, maxX)
        const y = clamp(activeDrag.top + event.clientY - activeDrag.startY, 8, maxY)
        activeDrag.x = x
        activeDrag.y = y
        if (Math.abs(x - activeDrag.left) + Math.abs(y - activeDrag.top) > 2) activeDrag.moved = true
        // Move the window contents without asking React to re-render on every
        // pointer event. The final coordinates become state on pointer-up.
        element.style.transform = `translate3d(${x - activeDrag.left}px, ${y - activeDrag.top}px, 0)`
        element.style.willChange = 'transform'
      }, [])

      const endDrag = useCallback(event => {
        const activeDrag = dragRef.current
        if (!activeDrag) return
        dragRef.current = null
        const element = rootRef.current
        if (element) {
          element.style.transform = ''
          element.style.willChange = ''
          if (activeDrag.moved) {
            element.style.left = `${activeDrag.x}px`
            element.style.top = `${activeDrag.y}px`
            element.style.right = 'auto'
            element.style.bottom = 'auto'
            patchPrefs({ x: activeDrag.x, y: activeDrag.y })
          }
        }
        try { event?.currentTarget?.releasePointerCapture?.(activeDrag.pointerId) } catch { /* optional */ }
      }, [patchPrefs])

      if (data?.nativeOverlay) return null
      if (!active) return null

      const collapsed = prefs.collapsed === true
      const hostWaitingForPermission = active.source === 'system:approval' && activePhase === 'waiting'
      const showPermission = Boolean(approval || hostPermission || hostWaitingForPermission)
      const rawPhase = PHASE[activePhase] ? activePhase : 'working'
      const phase = showPermission ? 'waiting' : rawPhase
      const permissionArrivedFresh = showPermission && !hostWaitingForPermission
      const displayMessage = permissionArrivedFresh
        ? '我需要你确认一下权限。'
        : active.message
      const effectiveNext = permissionArrivedFresh
        ? (approval ? '你点一下“允许一次”，我就接着做。' : '请在屏幕上的权限提示里确认。')
        : hostPermission && !approval
          ? '请在屏幕上的权限提示里确认。'
          : clean(active.next, MAX_NEXT)
      const permissionReason = approval
        ? cjkReason(approval, hostPermission?.message || '')
        : hostPermission
          ? clean(hostPermission.message, MAX_MESSAGE)
          : ''
      const statusLabel = PHASE[phase].label
      const showActivity = phase === 'working' && active.activity && active.activity !== displayMessage
      const displayText = showActivity
        ? active.activity
        : displayMessage
      const pillMessage = clean(displayText, 80)
      const lowBalance = data?.balance?.low === true

      const rootStyle = Number.isFinite(prefs.x) && Number.isFinite(prefs.y)
        ? { left: prefs.x, top: prefs.y }
        : { right: DEFAULT_RIGHT, bottom: DEFAULT_BOTTOM }

      const hasCustomPosition = Number.isFinite(prefs.x) && Number.isFinite(prefs.y)
      const rootClass = `cpb-root phase-${phase}${showPermission ? ' is-permission' : ''}${offline ? ' is-offline' : ''}${collapsed ? ' is-collapsed' : ''}`

      const styleTag = h('style', { key: 'cpb-style' }, CSS)

      if (collapsed) {
        const pillStatus = offline ? '连接中断' : statusLabel
        const pillText = offline ? '正在重连…' : (lowBalance ? `余额偏低 · ${pillMessage}` : pillMessage)
        const title = offline
          ? '连接中断，正在重连…'
          : `${statusLabel} · ${clean(displayText, 180)}${lowBalance ? ' · 余额偏低' : ''}`
        return h('div', { ref: rootRef, className: rootClass, style: rootStyle },
        styleTag,
        h('div', { className: 'cpb-stage' },
        h('button', {
          type: 'button',
          className: 'cpb-pill',
          'aria-label': `展开操作进度气泡，${title}`,
          title,
          onClick: () => patchPrefs({ collapsed: false }),
        },
        h('span', { className: 'cpb-logo' }, h(BubbleIcon)),
        h('span', { className: 'cpb-dot', 'aria-hidden': true }),
        h('span', { className: 'cpb-pill-chip' }, pillStatus),
        pillText ? h('span', { className: `cpb-pill-text${lowBalance && !offline ? ' is-low' : ''}` }, pillText) : null)))
      }

      const historyItems = Array.isArray(data?.history) ? data.history.slice(-8) : []

      const feed = h('div', {
        className: 'cpb-feed',
        ref: feedRef,
        'aria-live': 'polite',
        onScroll: event => {
          const node = event.currentTarget
          stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 36
        },
      },
        ...historyItems.map(item => h('div', {
          key: `old-${item.seq}`,
          className: 'cpb-bubble is-old',
        }, h('p', { className: 'cpb-text' }, item.message))),
        h('div', { key: `now-${active.seq}`, className: `cpb-bubble is-current phase-${phase}` },
          h('p', { className: 'cpb-text' }, displayMessage),
          showActivity
            ? h('div', { className: 'cpb-activity' },
              h('span', { className: 'cpb-bounce', 'aria-hidden': true },
                h('span'), h('span'), h('span')),
              h('span', null, `正在做：${clean(active.activity, MAX_MESSAGE)}`))
            : null,
          effectiveNext
            ? h('div', { className: 'cpb-next' },
              h('span', { className: 'cpb-next-label' }, '下一步'),
              h('span', { className: 'cpb-next-text' }, effectiveNext))
            : null))

      const permissionBlock = showPermission && (permissionReason || approval)
        ? h('div', {
          className: 'cpb-permission',
          role: 'group',
          'aria-label': '权限确认',
        },
        h('div', { className: 'cpb-permission-head' },
          h(LockIcon),
          h('span', null, approval ? '需要你点一下' : '需要你确认一下')),
        permissionReason ? h('p', { className: 'cpb-permission-msg' }, permissionReason) : null,
        approval
          ? h(React.Fragment, null,
            h('div', { className: 'cpb-permission-actions' },
              h('button', {
                type: 'button',
                className: 'cpb-btn cpb-btn-primary',
                disabled: Boolean(busyKey) || approval.answerable === false || offline,
                'aria-busy': busyKey === approvalKey ? 'true' : undefined,
                onClick: () => void answerApproval('allowed-once'),
              }, busyKey === approvalKey && busyDecision === 'allowed-once' ? '正在允许…' : '允许一次'),
              h('button', {
                type: 'button',
                className: 'cpb-btn cpb-btn-secondary',
                disabled: Boolean(busyKey) || approval.answerable === false || offline,
                onClick: () => void answerApproval('rejected'),
              }, busyKey === approvalKey && busyDecision === 'rejected' ? '正在拒绝…' : '拒绝这次操作')),
            h('p', { className: 'cpb-permission-note' }, '只会允许这一次，不会替你记住。和屏幕上的审批提示是同一个确认。'))
          : h('p', { className: 'cpb-permission-hint' }, '请在屏幕上的权限提示里确认。'),
        feedback ? h('p', { className: 'cpb-feedback', role: 'alert' }, feedback) : null)
        : null

      const usage = data?.usage || null
      const currentUsage = usage?.current || null
      const usageRounds = Array.isArray(usage?.rounds) ? usage.rounds : []
      const shownUsage = currentUsage || usageRounds[0] || null
      const cumulativeUsage = usage?.cumulative || null
      const usageParts = round => {
        const parts = [
          `输入 ${formatTokens(round.inputTokens)}`,
          `输出 ${formatTokens(round.outputTokens)}`,
        ]
        if (Number(round.cacheReadTokens) > 0) parts.push(`缓存读 ${formatTokens(round.cacheReadTokens)}`)
        if (Number(round.cacheWriteTokens) > 0) parts.push(`缓存写 ${formatTokens(round.cacheWriteTokens)}`)
        if (Number(round.reasoningTokens) > 0) parts.push(`推理 ${formatTokens(round.reasoningTokens)}`)
        return parts
      }
      const usageOutcomeLabel = outcome => ({
        completed: '完成',
        aborted: '中断',
        error: '出错',
        blocked: '受阻',
        'max-tokens': '达到上限',
        interrupted: '中断',
        forked: '分叉',
      }[outcome] || '结束')
      const usageHead = []
      if (currentUsage) usageHead.push(h('span', { key: 'tag', className: 'cpb-usage-tag' }, '本轮进行中'))
      else if (shownUsage) usageHead.push(h('span', { key: 'tag', className: 'cpb-usage-tag' }, '上一轮'))
      if (shownUsage) {
        if (shownUsage.steps === 0) {
          usageHead.push(h('span', { key: 'value', className: 'cpb-usage-empty' },
            currentUsage ? '等待模型返回用量…' : '这一轮没有调用模型'))
        } else if (!shownUsage.hasUsage) {
          usageHead.push(h('span', { key: 'value', className: 'cpb-usage-empty' }, '模型未返回本轮用量'))
        } else {
          usageHead.push(h('span', { key: 'value', className: 'cpb-usage-total' }, `${formatTokens(shownUsage.totalTokens)} tokens`))
        }
      } else {
        usageHead.push(h('span', { key: 'value', className: 'cpb-usage-empty' }, '还没有用量记录'))
      }
      const usageDetailParts = shownUsage && shownUsage.hasUsage ? usageParts(shownUsage) : []
      const usageMissingNote = shownUsage && Number(shownUsage.missingSteps) > 0
        ? `${shownUsage.missingSteps} 步没有返回用量记录`
        : ''
      const cumulativeText = cumulativeUsage && Number(cumulativeUsage.steps) > 0
        ? `本会话累计 ${cumulativeUsage.hasUsage ? `${formatTokens(cumulativeUsage.totalTokens)} tokens` : '暂未返回用量'}${Number(cumulativeUsage.missingSteps) > 0 ? ` · ${cumulativeUsage.missingSteps} 步未返回` : ''}`
        : ''
      const usageHistoryRows = usageRounds.map((round, index) => {
        const when = formatClock(round.endedAt || round.startedAt) || '--:--'
        return h('div', {
          key: `usage-${round.turn}-${round.startedAt}-${index}`,
          className: 'cpb-usage-record',
        },
        h('div', { className: 'cpb-usage-record-head' },
          h('span', null, `${when} · ${usageOutcomeLabel(round.outcome)}`),
          h('span', null, round.steps === 0
            ? '没有模型用量'
            : (round.hasUsage ? `${formatTokens(round.totalTokens)} tokens` : '未返回用量'))),
        round.hasUsage
          ? h('div', { className: 'cpb-usage-record-detail' }, usageParts(round).join(' · '))
          : null)
      })
      const balance = data?.balance || null
      const wallets = Array.isArray(balance?.wallets) ? balance.wallets : []
      const walletText = wallets.map(item => {
        const label = item.totalText || item.currency || ''
        return Number(item.bonus) > 0 && item.bonusText ? `${label}（含赠送 ${item.bonusText}）` : label
      }).join(' / ')
      let balanceText = '余额待查询'
      if (balance?.status === 'loading') {
        balanceText = wallets.length ? `余额 ${walletText}（刷新中…）` : '余额查询中…'
      } else if (balance?.status === 'ready') {
        balanceText = wallets.length ? `余额 ${walletText}` : '余额：暂无钱包记录'
      } else if (balance?.status === 'failed') {
        balanceText = wallets.length ? `上次余额 ${walletText}（刷新失败，稍后再试）` : '余额暂时查不到，稍后会自动重试'
      } else if (balance?.status === 'signed-out') {
        balanceText = '余额暂不可查（登录 DSH 账号后可查）'
      } else if (balance?.status === 'unavailable') {
        balanceText = '余额暂不可查（账号查询服务暂不可用）'
      } else if (wallets.length) {
        balanceText = `余额 ${walletText}`
      }
      const lowBalanceVisible = balance && balance.status !== 'signed-out' && balance.status !== 'unavailable'
      const lowNote = lowBalance && lowBalanceVisible ? '余额偏低，记得充值' : ''
      const balanceLoading = balance?.status === 'loading' || balanceBusy
      let compactUsage = '暂无用量'
      if (shownUsage) {
        if (shownUsage.steps === 0) compactUsage = currentUsage ? '本轮统计中' : '暂无用量'
        else if (!shownUsage.hasUsage) compactUsage = '用量未返回'
        else compactUsage = `${currentUsage ? '本轮' : '上一轮'} ${formatTokens(shownUsage.totalTokens)}`
      }
      const compactWalletText = wallets.map(item => item.totalText || item.currency || '').join(' / ')
      let compactBalance = '余额待查询'
      if (balance?.status === 'loading') {
        compactBalance = wallets.length ? `余额 ${compactWalletText}（刷新中…）` : '余额查询中…'
      } else if (balance?.status === 'ready') {
        compactBalance = wallets.length ? `余额 ${compactWalletText}` : '暂无钱包记录'
      } else if (balance?.status === 'failed') {
        compactBalance = wallets.length ? `余额 ${compactWalletText}（上次）` : '余额暂不可查'
      } else if (balance?.status === 'signed-out') {
        compactBalance = '余额不可查（未登录）'
      } else if (balance?.status === 'unavailable') {
        compactBalance = '余额不可查'
      } else if (wallets.length) {
        compactBalance = `余额 ${compactWalletText}`
      }
      const compactSummary = `${compactUsage} · ${compactBalance}${lowNote ? ' 偏低' : ''}`
      const compactLow = Boolean(lowNote)
      const usageExpandedBlock = h('section', {
        className: `cpb-usage${lowBalance ? ' is-low' : ''}`,
        'aria-label': 'token 用量与余额',
      },
      h('div', { className: 'cpb-usage-head' },
        h('span', { className: 'cpb-usage-title' }, '用量与余额'),
        h('div', { className: 'cpb-usage-actions' },
          h('button', {
            type: 'button',
            className: 'cpb-usage-btn',
            disabled: offline || balanceLoading,
            title: '刷新账号余额',
            onClick: () => void refreshBalance(),
          }, balanceLoading ? '刷新中…' : '刷新'),
          h('button', {
            type: 'button',
            className: 'cpb-usage-btn',
            'aria-expanded': usageOpen ? 'true' : 'false',
            title: '查看最近几轮的 token 消耗记录',
            onClick: () => setUsageOpen(value => !value),
          }, usageOpen ? '收起记录' : '记录'),
          h('button', {
            type: 'button',
            className: 'cpb-usage-btn',
            title: '收起用量与余额，只保留一行摘要',
            onClick: () => {
              setUsageOpen(false)
              patchPrefs({ usageExpanded: false })
            },
          }, '收起'))),
      h('div', { className: 'cpb-usage-main' }, ...usageHead),
      usageDetailParts.length > 0
        ? h('p', { className: 'cpb-usage-detail' }, usageDetailParts.join(' · '))
        : null,
      usageMissingNote ? h('p', { className: 'cpb-usage-note' }, usageMissingNote) : null,
      cumulativeText ? h('p', { className: 'cpb-usage-note' }, cumulativeText) : null,
      h('div', { className: `cpb-usage-balance${lowBalance ? ' is-low' : ''}` },
        h('span', null, balanceText),
        lowNote ? h('span', { className: 'cpb-usage-low', role: 'alert' }, lowNote) : null),
      balanceError ? h('p', { className: 'cpb-usage-error', role: 'alert' }, balanceError) : null,
      usageOpen
        ? h('div', { className: 'cpb-usage-history', 'aria-live': 'polite' },
          usageHistoryRows.length > 0
            ? h(React.Fragment, null, ...usageHistoryRows)
            : h('p', { className: 'cpb-usage-note' }, '完成一轮后，这里会出现用量记录。'))
        : null)
      const usageBlock = prefs.usageExpanded === true
        ? usageExpandedBlock
        : h('button', {
          type: 'button',
          className: `cpb-usage-compact${lowBalance ? ' is-low' : ''}`,
          'aria-expanded': 'false',
          title: '展开用量与余额，查看本轮 token、最近记录和账号余额',
          onClick: () => patchPrefs({ usageExpanded: true }),
        },
        h('span', { className: 'cpb-usage-compact-title' }, '用量与余额'),
        h('span', { className: `cpb-usage-compact-summary${compactLow ? ' is-low' : ''}` }, compactSummary),
        h('span', { className: 'cpb-usage-compact-chevron', 'aria-hidden': true }, '›'))

      const discussionItems = Array.isArray(data?.discussion) ? data.discussion.slice(-8) : []
      const discussionBlock = h('div', { className: 'cpb-discussion' },
        h('div', { className: 'cpb-discussion-head' },
          h('span', null, '想改哪里？'),
          data?.discussionPending
            ? h('span', { className: 'cpb-discussion-pending' }, '已发给助手，等它回应…')
            : null),
        discussionItems.length > 0
          ? h('div', { className: 'cpb-discussion-list', 'aria-live': 'polite' },
            ...discussionItems.map(item => h('p', {
              key: item.id,
              className: `cpb-discussion-msg ${item.role === 'user' ? 'is-user' : 'is-assistant'}`,
            }, item.text)))
          : null,
        h('div', { className: 'cpb-discussion-form' },
          h('textarea', {
            className: 'cpb-discussion-input',
            rows: 1,
            maxLength: 600,
            value: draft,
            disabled: offline,
            placeholder: '直接和助手说说想怎么改…',
            'aria-label': '给助手的临时修改建议',
            onChange: event => {
              setDraft(event.target.value)
              if (discussError) setDiscussError('')
            },
            onKeyDown: event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
                event.preventDefault()
                void sendDiscussion()
              }
            },
          }),
          h('button', {
            type: 'button',
            className: 'cpb-btn cpb-btn-primary cpb-discussion-send',
            disabled: sending || offline || !draft.trim(),
            onClick: () => void sendDiscussion(),
          }, sending ? '发送中…' : '发给助手')),
        discussError ? h('p', { className: 'cpb-discussion-error', role: 'alert' }, discussError) : null)

      return h('div', { ref: rootRef, className: rootClass, style: rootStyle },
        styleTag,
        h('div', { className: 'cpb-stage' },
        h('section', { className: `cpb-card${offline ? ' is-offline' : ''}`, 'aria-label': '电脑操作实时进度' },
          h('header', {
            className: 'cpb-head',
            title: '按住这里可以拖动气泡',
            onPointerDown: onHeadPointerDown,
            onPointerMove: onHeadPointerMove,
            onPointerUp: endDrag,
            onPointerCancel: endDrag,
          },
          h('span', { className: 'cpb-grip', 'aria-hidden': true }, h(GripIcon)),
          h('span', { className: 'cpb-logo' }, h(BubbleIcon)),
          h('div', { className: 'cpb-title-row' },
            h('span', { className: 'cpb-title' }, '操作进度'),
            h('span', { className: 'cpb-chip', 'aria-live': 'polite' },
              h('span', { className: 'cpb-dot', 'aria-hidden': true }),
              h('span', null, statusLabel))),
          hasCustomPosition ? h('button', {
            type: 'button',
            className: 'cpb-icon-btn',
            'aria-label': '把气泡放回默认位置',
            title: '回到默认位置',
            onClick: () => patchPrefs({ x: null, y: null }),
          }, h(ResetIcon)) : null,
          h('button', {
            type: 'button',
            className: 'cpb-icon-btn',
            'aria-label': '收起进度气泡',
            title: '收起气泡',
            onClick: () => patchPrefs({ collapsed: true }),
          }, h(CollapseIcon))),
          offline ? h('div', { className: 'cpb-connection', role: 'status' }, '连接中断，正在重连…') : null,
          h('div', { className: 'cpb-body' }, permissionBlock, feed, usageBlock, discussionBlock))))
    }

    return {
      inject: ['slots', 'uiSession'],
      apply(ctx) {
        const pendingStore = createPendingStore(ctx)
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'computer-progress-bubble',
          order: 80,
        }, props => h(Bubble, { ...props, pendingStore })))
      },
    }
  },
})
