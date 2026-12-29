import type {
  AnnotationFrame,
  AnnotationSession,
  AnnotationShape,
  BBoxPct,
  CaptureResult,
  MediaLayout,
  OutputPayload,
  PluginHost,
  Point,
  PointPct,
  PreparedOutput,
  Rect,
  SessionAsset,
} from '@ua/core';
import {
  addAttachment,
  addItem,
  addRedactionMask,
  attachmentsOf,
  bboxPctFromPoints,
  bboxPctToClientRect,
  clientPointToPct,
  computeRenderedMediaRect,
  createSession,
  nudgeShape,
  removeItem,
  removeRedactionMask,
  restoreSession,
  setEnvironment,
  updateItem,
} from '@ua/core';
import type { Notice, Tool } from './capsule.js';
import { createCapsule } from './capsule.js';
import { downloadBlob, writeClipboard } from './clipboard.js';
import { h, iconButton, setAttr, wrapTab } from './dom.js';
import { writeInOrder } from './draft-queue.js';
import type { NoteEditor } from './editor.js';
import { createNoteEditor } from './editor.js';
import { createHistory } from './history.js';
import type { HoverHighlight, HoverTarget } from './hover-highlight.js';
import { createHoverHighlight } from './hover-highlight.js';
import { isImeKey } from './ime.js';
import type { InspectorPopover } from './inspector.js';
import { createInspectorPopover } from './inspector.js';
import { hasMod, historyKey } from './keys.js';
import { deepActiveElement, focusUnlessElsewhere, isEventFor } from './layers.js';
import type { NoteEdge, NotePlace, NoteSide } from './layout.js';
import {
  DOCK_CONTENT,
  GAP,
  NOTE_EXTRAS,
  clampToMedia,
  fullscreenLayout,
  inlineLayout,
  isNarrow,
  placeCard,
  placeNote,
  shiftAbove,
  visibleArea,
} from './layout.js';
import type { Mark } from './marks.js';
import { createMarksLayer, DRAFT, markBounds } from './marks.js';
import type { MenuItem } from './menu.js';
import { createMenu } from './menu.js';
import { describeError, outOfReach } from './messages.js';
import type { AnnotatorHandle, MountAnnotatorOptions } from './options.js';
import type { Missing } from './payload.js';
import {
  attachmentsOf as referencesIn,
  exportFilename,
  hasImage,
  imageOf,
  jsonOf,
  missingFrom,
  nameOf,
  pngOf,
  textOf,
  textSources,
  UnusablePayloadError,
  withFileReference,
} from './payload.js';
import type { SendPreview } from './preview.js';
import { createSendPreview } from './preview.js';
import { withoutUncollected } from './restored.js';
import type { RetakeBar, RetakeEngine } from './retake.js';
import { createRetakeBar } from './retake.js';
import { defaultScopeKey } from './scope.js';
import type { ResolvedTheme, ThemeOption } from './theme.js';
import { createShell } from './shell.js';
import { stringsFor } from './strings.js';
import { filesOf, hasFiles, isEditable } from './transfer.js';
import type { TakenImages } from './tray.js';
import { wrongType } from './tray.js';
import { wordingFor } from './wording.js';

/** Shorter movements are clicks. */
const DRAG_THRESHOLD_PX = 4;
const SAVE_DELAY_MS = 400;
const NUDGE_COALESCE_MS = 600;
/** Eight lines. More text scrolls. */
const NOTE_TEXT_HEIGHT = 172;
const NOTE_FADE_MS = 100;
/** Long enough to read the confirmation before the layer closes. */
const SENT_NOTICE_MS = 900;
/** The same for a delivery that leaves something to do, like pasting. */
const NEXT_STEP_NOTICE_MS = 2200;
/** Closing asks the user instead of waiting longer for a slow storage. */
const CLOSE_SAVE_LIMIT_MS = 1500;
const STORE_NOTICE_MS = 300;
/** Until then the history is waited for without asking. */
const STORE_PATIENCE_MS = 5000;
/** With the layer gone nobody can decide any more, so a store that hangs is given up. */
const STORE_LIMIT_MS = 30_000;

const PENDING_FRAME_TEXT = {
  en: {
    capturing: 'Capturing page screenshot…',
    capturingShort: 'Capturing…',
    waitBeforeSend: 'Page screenshot is still capturing. Wait a moment before sending.',
    failed: 'Page screenshot failed. Retake to capture a valid image.',
    failedShort: 'Capture failed',
  },
  zh: {
    capturing: '正在截取页面画面…',
    capturingShort: '截屏中…',
    waitBeforeSend: '页面截图还在生成中，请稍候再发送。',
    failed: '页面截屏失败，请重新截屏以获取有效画面。',
    failedShort: '截屏失败',
  },
} as const;

/** Images pasted while no comment was open. They go to the annotation that is opened next. */
type Held = { files: File[]; el: HTMLElement; release(): void };
type Editing = {
  key: string;
  shape: AnnotationShape;
  field: NoteEditor;
  life: AbortController;
  /** Chosen when the note opens and kept, so that it never changes sides under the caret. */
  side?: NoteSide;
  edge?: NoteEdge;
};
type Drag = {
  id: number;
  start: { x: number; y: number };
  from: PointPct;
  startTarget: HoverTarget | null;
  moved: boolean;
  /** The press has closed a note. */
  isSwap: boolean;
};

const masksOf = (session: AnnotationSession) =>
  session.frames.flatMap(({ redactionMasks }) => redactionMasks);

/** Whether `now` hides an area that `before` shows. */
const hidesMore = (now: AnnotationSession, before: AnnotationSession): boolean =>
  masksOf(now).some(
    (a) => !masksOf(before).some((b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h),
  );

const maskSignature = (mask: BBoxPct): string => `${mask.x},${mask.y},${mask.w},${mask.h}`;

function outputIdOf(pluginHost: PluginHost, wanted: string | undefined, fallback: string) {
  const ids = pluginHost.list('output').map((plugin) => plugin.id);
  return [wanted, fallback].find((id) => id !== undefined && ids.includes(id));
}

function targetEdgeMidpoints(target: HoverTarget): readonly Point[] {
  if (target.edgeMidpoints && target.edgeMidpoints.length === 4) return target.edgeMidpoints;
  const { x, y, w, h: height } = target.rect;
  return [
    { x: x + w / 2, y },
    { x: x + w, y: y + height / 2 },
    { x: x + w / 2, y: y + height },
    { x, y: y + height / 2 },
  ];
}

function nearestPoint(point: Point, candidates: readonly Point[]): Point {
  let best = candidates[0] ?? point;
  let bestDist = Infinity;
  for (const candidate of candidates) {
    const dist = Math.hypot(candidate.x - point.x, candidate.y - point.y);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function shapesEqual(a: AnnotationShape, b: AnnotationShape): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'pin' && b.kind === 'pin') {
    return a.pointPct.x === b.pointPct.x && a.pointPct.y === b.pointPct.y;
  }
  if (a.kind === 'box' && b.kind === 'box') {
    return (
      a.bboxPct.x === b.bboxPct.x &&
      a.bboxPct.y === b.bboxPct.y &&
      a.bboxPct.w === b.bboxPct.w &&
      a.bboxPct.h === b.bboxPct.h
    );
  }
  if (a.kind === 'arrow' && b.kind === 'arrow') {
    return (
      a.fromPct.x === b.fromPct.x &&
      a.fromPct.y === b.fromPct.y &&
      a.toPct.x === b.toPct.x &&
      a.toPct.y === b.toPct.y &&
      (a.bend ?? 0) === (b.bend ?? 0)
    );
  }
  return false;
}

export function mountAnnotator(
  container: HTMLElement | ShadowRoot,
  options: MountAnnotatorOptions,
): AnnotatorHandle {
  const { pluginHost } = options;
  const layoutMode = options.layout ?? 'fullscreen';
  const { target } = options;
  if (layoutMode === 'inline' && !target) throw new TypeError('Inline layout needs a target element');

  const restored =
    options.initialSession &&
    withoutUncollected(options.initialSession, {
      enrichers: pluginHost.list('enricher'),
      environment: options.environment,
    });
  let session =
    restored ??
    createSession({
      scopeKey: options.scopeKey ?? defaultScopeKey(options.frame),
      frame: options.frame,
    });
  if (options.environment) session = setEnvironment(session, options.environment);
  const frame = () => session.frames[0] ?? options.frame;
  if (options.runtimeCapabilities) {
    pluginHost.attachFrame(
      { frame: frame(), runtimeCapabilities: options.runtimeCapabilities },
      { target },
    );
  }

  const returnFocusTo = deepActiveElement();
  let resolvedTheme: ResolvedTheme = 'light';
  const shell = createShell(container, layoutMode, {
    ...(options.theme !== undefined && { theme: options.theme }),
    onThemeChange: (next) => {
      resolvedTheme = next;
      capsule.setTheme(resolvedTheme);
    },
  });
  resolvedTheme = shell.host.dataset.theme === 'dark' ? 'dark' : 'light';
  const { root, ui, signal } = shell;
  const strings = stringsFor(options.language);
  ui.lang = strings.locale;
  const { hints, notices } = strings;
  const pendingText = PENDING_FRAME_TEXT[strings.language];

  let tool: Tool = 'annotate';
  let mediaReady = layoutMode === 'inline';
  let layout: MediaLayout | null = null;
  let editing: Editing | null = null;
  /** A note that Escape has discarded, kept as it was for as long as Undo is offered. */
  let discarded: Editing | null = null;
  /** The notice on screen is over as soon as the user goes on. */
  let hasPassingNotice = false;
  /** The note that is fading out. */
  let fading: { finish(): void } | null = null;
  /** A saved note that stays in sight while the press lasts that may open the next one. */
  let staying: HTMLElement | null = null;
  /** How far the picture has moved so that a docked note does not hide the mark. */
  let shift = 0;
  let drag: Drag | null = null;
  let previewArrow: { fromPct: PointPct; toPct: PointPct; bend?: number } | null = null;
  let shapePreview: { key: string; shape: AnnotationShape } | null = null;
  let lastSelectedId: string | null = null;
  let crop: BBoxPct | null = null;
  let held: Held | null = null;
  let menu: { el: HTMLElement; life: AbortController } | null = null;
  let inspector: { popover: InspectorPopover; life: AbortController } | null = null;
  let retake: { bar: RetakeBar; life: AbortController } | null = null;
  let activeEngine: RetakeEngine | undefined =
    options.activeRetakeEngine ?? options.retakeEngines?.[0];
  let preview: SendPreview | null = null;
  let confirming = false;
  /** An export is running. Exports are not repeated until it settles or stalls. */
  let exporting = 0;
  let exportRun = 0;
  /** Why there is no picture. Learned from a failure, so that the menu stops offering image exports. */
  let noPicture: string | null = null;
  let noText = false;
  let sent = false;
  /** Whether a sent session has reached the history. */
  let history: 'done' | 'running' | 'failed' = 'done';
  let stored: Promise<void> = Promise.resolve();
  let leaving = false;
  /** What a delivery left out while its other half is still on offer. Until then nothing is sent. */
  let unfinished: Missing | null = null;
  /**
   * The annotations, as `itemsKey`, of which a delivery took everything but the picture and left
   * that to the export menu. Once it leaves there too, they are sent.
   */
  let pictureOwed: string | null = null;
  /** The draft is being saved before the layer goes away. A send must not start under it. */
  let closing = false;
  let closed = false;
  /** The write that still ran when the layer went away. */
  let lastWrite: Promise<unknown> | null = null;
  let frameGeneration = 0;
  let pendingFrameState: 'idle' | 'pending' | 'failed' = 'idle';
  let pendingFrameError: string | null = null;
  let showingPendingNotice = false;
  let sendId = outputIdOf(pluginHost, options.outputs?.send, 'image-edit-prompt');
  const sendDelivery = () =>
    pluginHost.list('output').find(({ id }) => id === sendId)?.delivery?.();
  const sendWording = () => wordingFor(sendDelivery(), strings);

  /** Auto-detected masks present on the initial (or latest retaken) frame; excluded from manual dirty state. */
  let initialMasks: string[] = frame().redactionMasks.map(maskSignature);

  function manualMasks(): BBoxPct[] {
    const remaining = [...initialMasks];
    const manual: BBoxPct[] = [];
    for (const mask of frame().redactionMasks) {
      const sig = maskSignature(mask);
      const idx = remaining.indexOf(sig);
      if (idx !== -1) remaining.splice(idx, 1);
      else manual.push(mask);
    }
    return manual;
  }

  /** Changes when the user edits an annotation, not when enrichment arrives. */
  const itemsKey = () => session.items.map(({ id, revision }) => `${id}:${revision}`).join();
  /** Counts both annotation edits and manual redaction masks beyond initial auto-detected masks. */
  const dirtyKey = () => `${itemsKey()}|${manualMasks().map(maskSignature).join(';')}`;
  /** Work that already left through an export with all it holds, as `dirtyKey`. */
  let exportedDirty = '|';

  const steps = createHistory<AnnotationSession>();
  /** Enrichment and images that are still being decoded. Outputs wait for all of it. */
  const background = new Set<Promise<unknown>>();
  /** The part of `background` that would be lost with the layer. */
  const landing = new Set<Promise<unknown>>();
  /** Number of images by annotation that are still being decoded. */
  const arriving = new Map<string, number>();
  const limits = pluginHost.attachmentLimits;
  const deps = { attachmentLimits: limits };
  const screenshotOutput = () =>
    outputIdOf(pluginHost, options.outputs?.screenshot, 'screenshot-export');
  const annotatedOutput = () =>
    outputIdOf(pluginHost, options.outputs?.annotated, 'ai-clipboard-som');
  const jsonOutput = () => outputIdOf(pluginHost, options.outputs?.json, 'json-export');
  /** The export menu has an entry that gives the picture. */
  const canExportPicture = () =>
    noPicture === null && (screenshotOutput() ?? annotatedOutput()) !== undefined;
  /** The screenshot shows the picture alone, so annotations are neither needed nor gone with it. */
  const isPlain = (outputId: string | undefined) =>
    outputId !== undefined && outputId === screenshotOutput();
  /** A lone box would be read as the area to crop, so the whole image travels without items. */
  const wholeImage = (): AnnotationSession => ({ ...session, items: [] });

  const magneticEnabled = () =>
    options.resolveMagneticTarget !== undefined && options.magneticSnap !== false;

  function resolveSnapPoint(point: Point, altKey: boolean, mode: 'center' | 'edge'): Point | null {
    if (!magneticEnabled() || altKey || !options.resolveMagneticTarget) return null;
    const hit = options.resolveMagneticTarget(point);
    if (!hit || hit.rect.w <= 0 || hit.rect.h <= 0) return null;
    if (mode === 'center') {
      return { x: hit.rect.x + hit.rect.w / 2, y: hit.rect.y + hit.rect.h / 2 };
    }
    return nearestPoint(point, targetEdgeMidpoints(hit));
  }

  function clientToClampedPct(point: Point, mediaLayout: MediaLayout): PointPct | null {
    const clamped = clampToMedia(point, mediaLayout);
    if (!clamped) return null;
    const hit = clientPointToPct(clamped, mediaLayout);
    return hit.ok ? hit.pointPct : null;
  }

  // --- Elements -----------------------------------------------------------------------------

  const surface = h('div', {
    class: 'surface',
    tabindex: -1,
    role: 'group',
    'aria-label': strings.tools.canvas,
  });
  const marks = createMarksLayer({
    signal,
    strings,
    onSelect: (key, isKeyboard) => {
      if (key !== DRAFT) openItem(key, isKeyboard);
    },
    onRemove: (key) => {
      if (key !== DRAFT && !sent) removeAnnotation(key);
    },
    onRemoveMask: (index) => edit(removeRedactionMask(session, frame().id, index)),
    onShapePreview: (key, shape) => {
      shapePreview = { key, shape };
      if (editing?.key === key) editing.shape = shape;
      render();
    },
    onShapeCommit: (key, shape) => {
      shapePreview = null;
      if (key === DRAFT) {
        if (editing?.key === DRAFT) {
          editing.shape = shape;
          render();
        }
        return;
      }
      if (sent) return;
      lastSelectedId = key;
      if (editing?.key === key) editing.shape = shape;
      edit(updateItem(session, key, { shape }, deps));
      enrich(key);
    },
    onNudge: (key, dxPct, dyPct) => {
      if (sent || editing !== null || key === DRAFT) return;
      const item = session.items.find((candidate) => candidate.id === key);
      if (!item) return;
      const nextShape = nudgeShape(item.shape, dxPct, dyPct);
      if (shapesEqual(item.shape, nextShape)) return;
      lastSelectedId = key;
      forgetDiscarded();
      steps.pushCoalesced(`nudge:${key}`, session, NUDGE_COALESCE_MS);
      setSession(updateItem(session, key, { shape: nextShape }, deps));
      enrich(key);
    },
    ...(magneticEnabled() && { resolveSnapPoint }),
  });
  const dragBox = h('div', { class: 'drag', hidden: true });
  const cropBar = h('div', { class: 'crop-bar float', role: 'group', 'aria-label': strings.tools.selected });
  const overlay = h('div');
  const capsule = createCapsule({
    signal,
    strings,
    onTool: (next) => setTool(next),
    ...(options.onRetake && { onRetake: () => enterRetake() }),
    onInspect: () => (inspector ? closeInspector() : openInspector()),
    onToggleTheme: () => {
      const next: ThemeOption = resolvedTheme === 'dark' ? 'light' : 'dark';
      resolvedTheme = shell.setTheme(next);
      capsule.setTheme(resolvedTheme);
    },
    onExport: () => (menu ? closeMenu() : openMenu()),
    onSend: () => openPreview(),
    onClose: () => void requestClose(),
    onDiscard: () => finish('dismissed', false),
    onKeep: () => setConfirming(false),
  });

  let mediaImg: HTMLImageElement | null = null;
  let currentMediaUrl: string | null = null;
  let mediaSwapSeamless = false;

  function revokeMediaUrl(): void {
    if (currentMediaUrl !== null) {
      URL.revokeObjectURL(currentMediaUrl);
      currentMediaUrl = null;
    }
  }
  signal.addEventListener('abort', revokeMediaUrl, { once: true });

  function loadMediaFrame(box: HTMLElement, img: HTMLImageElement, targetFrame: AnnotationFrame, seamless: boolean): void {
    const { asset, surface: meta } = targetFrame;
    setAttr(box, 'data-exact', meta.kind === 'viewport');
    setAttr(shell.host, 'data-rounded', meta.kind === 'media');
    mediaSwapSeamless = seamless;
    if (!seamless) {
      box.dataset.state = 'loading';
      mediaReady = false;
    }
    revokeMediaUrl();
    const url = asset.kind === 'blob' ? URL.createObjectURL(asset.blob) : asset.url;
    if (asset.kind === 'blob') currentMediaUrl = url;
    img.src = url;
  }

  function createMedia(): HTMLElement {
    const box = h('div', { class: 'media', 'data-state': 'loading' });
    const img = h('img', { alt: '', draggable: 'false' });
    mediaImg = img;
    const settle = (state: 'ready' | 'error') => {
      if (state === 'error' && mediaSwapSeamless) {
        mediaSwapSeamless = false;
        return;
      }
      mediaSwapSeamless = false;
      box.dataset.state = state;
      mediaReady = state === 'ready';
      if (state === 'error') {
        notify({ tone: 'error', text: notices.notLoaded });
      }
      render();
    };
    img.addEventListener('load', () => settle('ready'), { signal });
    img.addEventListener('error', () => settle('error'), { signal });
    box.append(img);
    loadMediaFrame(box, img, frame(), false);
    return box;
  }

  const backdrop = layoutMode === 'fullscreen' ? h('div', { class: 'backdrop' }) : null;
  const media = layoutMode === 'fullscreen' ? createMedia() : null;
  const hoverHighlight: HoverHighlight | null =
    magneticEnabled() && options.resolveMagneticTarget
      ? createHoverHighlight({
          resolveTarget: options.resolveMagneticTarget,
          signal,
          listenTarget: surface,
          getOrigin: () => {
            const box = shell.host.getBoundingClientRect();
            return { x: box.x, y: box.y };
          },
          isActive: () =>
            mediaReady &&
            !sent &&
            !preview &&
            !retake &&
            !editing &&
            !menu &&
            !confirming &&
            (!drag || tool === 'arrow') &&
            (tool === 'annotate' || tool === 'arrow'),
        })
      : null;

  ui.append(...(backdrop && media ? [backdrop, media] : []), surface);
  if (hoverHighlight) ui.append(hoverHighlight.el);
  // Last, so that it covers the capsule too.
  const modal = h('div');
  ui.append(marks.el, dragBox, overlay, capsule.dock, modal);

  // --- Frame replacement (Retake & pendingFrame) -------------------------------------------

  function applyCapturedFrame(
    captured: CaptureResult,
    { preserveManualMasks, seamless }: { preserveManualMasks: boolean; seamless: boolean },
  ): void {
    if (closed || signal.aborted) return;
    const prevFrame = frame();
    const keptManual = preserveManualMasks ? manualMasks() : [];
    const nextMasks = [...captured.frame.redactionMasks];
    for (const mask of keptManual) {
      const sig = maskSignature(mask);
      if (!nextMasks.some((candidate) => maskSignature(candidate) === sig)) {
        nextMasks.push(mask);
      }
    }
    const nextFrame: AnnotationFrame = {
      ...captured.frame,
      redactionMasks: nextMasks,
    };

    initialMasks = captured.frame.redactionMasks.map(maskSignature);
    noPicture = null;

    if (prevFrame.id !== nextFrame.id) {
      pluginHost.releaseFrame(prevFrame.id);
      steps.map((snap) => ({
        ...snap,
        frames: snap.frames.map((f) => (f.id === prevFrame.id ? { ...f, id: nextFrame.id } : f)),
        items: snap.items.map((item) =>
          item.frameId === prevFrame.id ? { ...item, frameId: nextFrame.id } : item,
        ),
      }));
    }
    if (captured.runtimeCapabilities) {
      pluginHost.attachFrame({ ...captured, frame: nextFrame }, { target });
    }

    const updatedItems = session.items.map((item) => {
      const { cropAsset: _dropped, ...enrichment } = item.enrichment;
      return { ...item, frameId: nextFrame.id, enrichment };
    });
    const nextSession: AnnotationSession = {
      ...session,
      revision: session.revision + 1,
      updatedAt: Date.now(),
      frames: [nextFrame],
      items: updatedItems,
    };

    if (media && mediaImg) {
      loadMediaFrame(media, mediaImg, nextFrame, seamless);
    }

    if (!captured.pendingFrame) {
      pendingFrameState = 'idle';
      pendingFrameError = null;
      if (showingPendingNotice) notify(null);
    }
    setSession(nextSession);
    for (const item of nextSession.items) enrich(item.id);
    if (captured.pendingFrame) watchPendingFrame(captured.pendingFrame);
  }

  function notifyPendingBlocked(): void {
    if (pendingFrameState === 'pending') {
      notify({ tone: 'info', text: pendingText.waitBeforeSend });
    } else if (pendingFrameState === 'failed') {
      notify({
        tone: 'error',
        text: pendingFrameError ?? pendingText.failed,
        ...(options.onRetake && {
          action: { label: strings.toolbar.retake, run: () => enterRetake() },
        }),
      });
    }
  }

  function watchPendingFrame(pending: Promise<CaptureResult>): void {
    const gen = ++frameGeneration;
    pendingFrameState = 'pending';
    pendingFrameError = null;
    notify({ tone: 'progress', text: pendingText.capturing });
    showingPendingNotice = true;
    render();
    void pending.then(
      (upgraded) => {
        if (closed || signal.aborted || gen !== frameGeneration) return;
        applyCapturedFrame(upgraded, { preserveManualMasks: true, seamless: true });
      },
      (error: unknown) => {
        if (closed || signal.aborted || gen !== frameGeneration) return;
        pendingFrameState = 'failed';
        pendingFrameError = describeError(error, strings);
        if (preview) closePreview();
        if (tool === 'crop') setTool('annotate');
        notify({
          tone: 'error',
          text: pendingFrameError,
          ...(options.onRetake && {
            action: { label: strings.toolbar.retake, run: () => enterRetake() },
          }),
        });
        render();
      },
    );
  }

  function setCanvasHidden(hidden: boolean): void {
    if (backdrop) backdrop.hidden = hidden;
    if (media) media.hidden = hidden;
    surface.hidden = hidden || layout === null;
    if (hoverHighlight) {
      if (hidden) hoverHighlight.clear();
      hoverHighlight.setEnabled(!hidden);
    }
    marks.el.hidden = hidden || layout === null;
    dragBox.hidden = true;
    overlay.hidden = hidden || layout === null;
    capsule.dock.hidden = hidden;
    shell.host.style.setProperty(
      'pointer-events',
      hidden || layoutMode === 'inline' ? 'none' : 'auto',
      'important',
    );
  }

  function exitRetake(): void {
    if (!retake) return;
    retake.bar.destroy();
    retake.life.abort();
    retake = null;
    setCanvasHidden(false);
    render();
    focusUnlessElsewhere(surface);
  }

  function enterRetake(): void {
    if (retake || sent || closing || preview || !options.onRetake) return;
    if (!settleEditor()) return;
    closeMenu();
    closeInspector();
    setConfirming(false);
    notify(null);
    setCanvasHidden(true);

    const retakeLife = new AbortController();
    const retakeSignal = AbortSignal.any([signal, retakeLife.signal]);
    const bar = createRetakeBar({
      strings,
      signal: retakeSignal,
      ...(options.retakeEngines && { engines: options.retakeEngines }),
      ...(activeEngine && { engine: activeEngine }),
      onEngineChange: (engine) => {
        activeEngine = engine;
      },
      onBack: () => exitRetake(),
      onCapture: async (engine) => {
        activeEngine = engine ?? activeEngine;
        bar.el.hidden = true;
        try {
          const captured = await options.onRetake?.(activeEngine);
          if (closed || signal.aborted) return;
          if (captured) {
            frameGeneration += 1;
            exitRetake();
            applyCapturedFrame(captured, { preserveManualMasks: false, seamless: false });
          } else if (retake?.bar === bar) {
            bar.el.hidden = false;
          }
        } catch (error) {
          if (closed || signal.aborted) return;
          exitRetake();
          notify({ tone: 'error', text: describeError(error, strings) });
        }
      },
    });
    retake = { bar, life: retakeLife };
    modal.append(bar.el);
  }

  // --- Rendering ----------------------------------------------------------------------------

  const viewport = () => ({ w: window.innerWidth, h: window.innerHeight });

  function currentMarks(): Mark[] {
    const saved = session.items.map(({ id, shape, seq, comment, attachmentIds = [] }) => ({
      key: id,
      shape: shapePreview?.key === id ? shapePreview.shape : shape,
      seq,
      comment,
      images: attachmentIds.length + (arriving.get(id) ?? 0),
    }));
    if (editing?.key !== DRAFT) return saved;
    // It appears together with its note.
    const isInstant = editing.field.el.hasAttribute('data-swap');
    const draftShape = shapePreview?.key === DRAFT ? shapePreview.shape : editing.shape;
    return [...saved, { key: DRAFT, shape: draftShape, seq: null, comment: '', images: 0, isInstant }];
  }

  /** Little is left beside the buttons of a small window, so those texts have a short form. */
  const fitting = ({ wide, narrow }: { wide: string; narrow: string }): string =>
    viewport().w <= 600 ? narrow : wide;

  function hint(): string {
    if (sent) return sendWording().sent;
    if (!mediaReady) return fitting(media?.dataset.state === 'error' ? hints.noImage : hints.loading);
    if (pendingFrameState === 'pending') {
      return fitting({ wide: pendingText.capturing, narrow: pendingText.capturingShort });
    }
    if (pendingFrameState === 'failed') {
      return fitting({ wide: pendingText.failed, narrow: pendingText.failedShort });
    }
    if (tool === 'arrow') return fitting(hints.arrow);
    if (tool === 'redact') return fitting(hints.blackOut);
    if (tool === 'crop') return fitting(hints.select);
    const count = session.items.length;
    return fitting(count === 0 ? hints.start : hints.count(count));
  }

  function place(el: HTMLElement, rect: Parameters<typeof placeCard>[0]): void {
    const size = { w: el.offsetWidth, h: el.offsetHeight };
    const { x, y } = placeCard(rect, size, viewport());
    const origin = shell.host.getBoundingClientRect();
    // Not `transform`: that property carries the entrance motion.
    el.style.left = `${x - origin.x}px`;
    el.style.top = `${y - origin.y}px`;
  }

  const shifted = (from: MediaLayout): MediaLayout =>
    shift === 0 ? from : { ...from, contentBox: { ...from.contentBox, y: from.contentBox.y + shift } };

  /** Returns the layout that leaves the mark visible. Neither place depends on the content. */
  function placeEditor(
    current: Editing,
    from: MediaLayout,
    origin: { x: number; y: number },
  ): MediaLayout {
    const { shape, field } = current;
    const area = visibleArea();
    const bar = capsule.dock.getBoundingClientRect();
    const { all, badge } = markBounds(shape, from, viewport());
    const canShift = layoutMode === 'fullscreen' && isNarrow(area);
    const textHeight = Math.min(NOTE_TEXT_HEIGHT, area.h * 0.4);
    const at = placeNote({
      mark: all,
      // Puts the first line level with the number of a pin.
      top: shape.kind === 'pin' ? badge.y - 8 : badge.y + badge.h,
      bottom: shape.kind === 'pin' ? badge.y + badge.h + 8 : all.y + all.h,
      area,
      avoid: { x: bar.x, y: bar.y, w: bar.width, h: bar.height },
      side: current.side,
      edge: current.edge,
      full: textHeight + NOTE_EXTRAS,
      canShift,
    });
    current.side = at.side;
    current.edge = at.edge;
    const { style } = field.el;
    field.restOn(at.edge);
    style.left = `${at.x - origin.x}px`;
    style.top = `${at.y - origin.y}px`;
    // Leaves the growth to the browser. `transform` carries the entrance motion.
    style.translate = at.edge === 'bottom' ? '0 -100%' : '';
    style.width = `${at.w}px`;
    style.setProperty('--composer-text', `${textHeight}px`);
    shift = canShift ? shiftAbove(at, all, area) : 0;
    // The mark is often higher than it has to be, and then there is more room above the dock.
    const free = at.side === 'dock' && at.edge === 'bottom' ? at.y - all.y - all.h - shift - GAP : 0;
    fitInto(field, { ...at, h: Math.max(at.h, Math.min(at.room, free)) });
    const height = field.el.offsetHeight;
    const within = (value: number, size: number) => Math.max(0, Math.min(value, size));
    const originX = within(badge.x + badge.w / 2 - at.x, at.w);
    const y = at.edge === 'bottom' ? at.y - height : at.y;
    const originY = within(badge.y + shift + badge.h / 2 - y, height);
    style.transformOrigin = `${originX}px ${originY}px`;
    return shifted(from);
  }

  /**
   * Text gives way first, down to three lines, then the images get smaller, then they scroll. Only
   * then a docked note takes the room that shows the mark. Messages never give way.
   */
  function fitInto({ el, messageHeight }: NoteEditor, { side, h: height, room }: NotePlace): void {
    const cs = getComputedStyle(el);
    const chrome =
      Number.parseFloat(cs.paddingTop) +
      Number.parseFloat(cs.paddingBottom) +
      Number.parseFloat(cs.borderTopWidth) +
      Number.parseFloat(cs.borderBottomWidth);
    // Not scrollHeight, which leaves out the padding/border at the end.
    const needed = () =>
      [...el.children].reduce(
        (sum, part) => sum + (part instanceof HTMLElement && part.localName !== 'dialog' ? part.offsetHeight : 0),
        chrome,
      );
    const most = side === 'dock' ? Math.min(height, DOCK_CONTENT + messageHeight()) : height;
    for (const step of [false, 'little', 'scarce', 'over', 'none'] as const) {
      setAttr(el, 'data-room', step);
      el.style.maxHeight = `${step === 'over' ? Math.min(room, needed()) : step === 'none' ? room : most}px`;
      // Each part is rounded.
      if (needed() <= el.offsetHeight + 1) return;
    }
  }

  function activeInspectorItemId(): string | null {
    if (editing && editing.key !== DRAFT) return editing.key;
    if (lastSelectedId && session.items.some(({ id }) => id === lastSelectedId)) {
      return lastSelectedId;
    }
    return null;
  }

  function syncInspector(): void {
    inspector?.popover.update({ session, selectedId: activeInspectorItemId() });
  }

  function render(): void {
    if (closed || retake) return;
    const size = viewport();
    layout =
      layoutMode === 'inline' && target ? inlineLayout(target, frame()) : fullscreenLayout(frame(), size);
    const box = shell.host.getBoundingClientRect();
    const origin = { x: box.x, y: box.y };
    if (editing && layout) layout = placeEditor(editing, layout, origin);
    // While pressing, the picture must stay under the pointer.
    else if (drag && layout) layout = shifted(layout);
    else shift = 0;
    const isAboveBar = editing?.side === 'dock' && editing.edge === 'bottom';
    capsule.lift(isAboveBar ? editing!.field.el.offsetHeight + 8 : 0);
    const fit = (el: HTMLElement, rect: { x: number; y: number; w: number; h: number }) => {
      el.style.left = `${rect.x - origin.x}px`;
      el.style.top = `${rect.y - origin.y}px`;
      el.style.width = `${rect.w}px`;
      el.style.height = `${rect.h}px`;
    };
    surface.hidden = layout === null;
    if (layout) {
      fit(surface, layout.contentBox);
      if (media) fit(media, computeRenderedMediaRect(layout));
    }
    surface.setAttribute('aria-disabled', String(!mediaReady || sent));
    marks.update({
      marks: currentMarks(),
      masks: frame().redactionMasks,
      masksEditable: tool === 'redact' && !sent,
      selectable: (tool === 'annotate' || tool === 'arrow') && !sent,
      draggableBoxes: tool === 'annotate' && !sent,
      editing: editing !== null,
      selected: editing ? editing.key : null,
      crop,
      previewArrow,
      layout,
      viewport: size,
      origin,
    });
    overlay.hidden = layout === null;
    if (crop && layout) place(cropBar, bboxPctToClientRect(crop, layout));
    const count = session.items.length;
    const words = sendWording();
    capsule.update({
      tool,
      hint: hint(),
      // It always works then, and the bar must not change its width when a note is saved.
      offerPaste: mediaReady && !sent && tool === 'annotate',
      busy: !mediaReady || sent || closing || exporting !== 0,
      canSend: sendId !== undefined && pendingFrameState === 'idle' && (count > 0 || isPlain(sendId)),
      sendLabel: words.action,
      sendTitle: words.tooltip,
      menuOpen: menu !== null,
      inspectOpen: inspector !== null,
      theme: resolvedTheme,
      confirm: confirming ? fitting(strings.confirm.question) : null,
    });
    syncInspector();
  }

  let frameRequest = 0;
  const scheduleRender = () => {
    frameRequest ||= requestAnimationFrame(() => {
      frameRequest = 0;
      capsule.clamp();
      render();
    });
  };
  signal.addEventListener('abort', () => cancelAnimationFrame(frameRequest), { once: true });

  const notify = (notice: Notice | null) => {
    hasPassingNotice = false;
    showingPendingNotice = false;
    capsule.notify(notice);
  };

  // --- Session, drafts, enrichment ------------------------------------------------------------

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  // Closing stores the session again when something was dropped, so that it goes from the disk too.
  let savedRevision = restored === options.initialSession ? session.revision : -1;
  let saveFailed = false;
  /** What the store holds of this session, as far as this layer knows. */
  let inStore: AnnotationSession | null = restored ?? null;
  const canStore = () => options.persist !== false && pluginHost.list('storage').length > 0;

  function setSession(next: AnnotationSession): void {
    if (closed) return;
    session = next;
    options.onSessionChange?.(session);
    // A late change must not write a draft again that sending has cleared.
    if (canStore() && !sent) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => void save(), SAVE_DELAY_MS);
    }
    render();
  }

  /** A change by the user, i.e. one step of undo. Everything else goes through `setSession`. */
  function edit(next: AnnotationSession): void {
    forgetDiscarded();
    steps.push(session);
    setSession(next);
  }

  function travel(direction: 'undo' | 'redo'): void {
    const target = steps[direction](session);
    if (!target) return;
    const before = new Map(session.items.map(({ id, revision }) => [id, revision]));
    setSession(restoreSession(session, target));
    for (const { id, revision } of session.items) if (before.get(id) !== revision) enrich(id);
  }

  /** Resolves to true when the newest session is stored. */
  function save(): Promise<boolean> {
    clearTimeout(saveTimer);
    return writeInOrder(pluginHost, session.scopeKey, async () => {
      while (session.revision !== savedRevision) {
        if (!canStore()) return false;
        const writing = session;
        let isOutdated = false;
        // Without the area that the user has just hidden, nothing may be written any more.
        const isCurrent = () => !(isOutdated = hidesMore(session, writing));
        try {
          await pluginHost.saveDraft(writing, { isCurrent });
          if (isOutdated) continue;
          inStore = writing;
          savedRevision = writing.revision;
          saveFailed = false;
        } catch (error) {
          await dropExposed();
          if (!saveFailed && !closed) notify({ tone: 'error', text: describeError(error, strings) });
          saveFailed = true;
          return false;
        }
      }
      return true;
    });
  }

  /** No draft is better than one that still shows an area the user has hidden since. */
  async function dropExposed(): Promise<void> {
    if (!inStore || !hidesMore(session, inStore)) return;
    try {
      await pluginHost.clearDraft(session.scopeKey);
      inStore = null;
    } catch {
      // The next save that fails tries again.
    }
  }

  function inBackground(work: Promise<unknown>, sets = [background]): void {
    const run = work.finally(() => sets.forEach((set) => set.delete(run)));
    for (const set of sets) set.add(run);
  }

  function enrich(itemId: string): void {
    const work = pluginHost
      .enrichItem({
        itemId,
        getSession: () => session,
        commit: (next) => setSession(next),
        signal,
      })
      // Failures are reported through the host's `onWarning` and never block annotating.
      .catch(() => undefined);
    inBackground(work);
  }

  /** Loops, because an image that lands starts another enrichment. */
  async function settled(): Promise<void> {
    while (background.size > 0) await Promise.allSettled([...background]);
  }

  /**
   * Images of a comment that was submitted before they were decoded. Like enrichment they apply to
   * the newest session, and only while their annotation exists.
   */
  async function land(itemId: string, pending: TakenImages['pending']): Promise<void> {
    for (const [i, image] of pending.entries()) {
      const asset = await image;
      arriving.set(itemId, pending.length - i - 1);
      const item = session.items.find(({ id }) => id === itemId);
      if (closed || !item) return;
      try {
        if (!asset) throw new Error('Unreadable image');
        setSession(addAttachment(session, itemId, asset, deps));
        for (const open of [editing, discarded]) if (open?.key === itemId) open.field.adopt(asset);
      } catch {
        notify({ tone: 'error', text: strings.images.lost(item.seq) });
        render();
      }
    }
    enrich(itemId);
  }

  // --- Note of a mark ---------------------------------------------------------------------------

  /** `isSwap`: the note of another mark was just there, so this one takes its place at once. */
  type Opening = { isKeyboard?: boolean; isSwap?: boolean };

  function shapeLabel(shape: AnnotationShape): string {
    if (shape.kind === 'box') return strings.note.shapeBox;
    if (shape.kind === 'arrow') return strings.note.shapeArrow;
    return strings.note.shapePin;
  }

  function itemTargetLabel(id: string, shape: AnnotationShape): string {
    const item = session.items.find((candidate) => candidate.id === id);
    const dom = item?.enrichment.dom;
    if (dom && 'matches' in dom && dom.matches[0]) {
      const m = dom.matches[0];
      return m.cssSelector || m.tagName.toLowerCase();
    }
    return shapeLabel(shape);
  }

  function openEditor(
    key: string,
    shape: AnnotationShape,
    {
      comment = '',
      attachments = [],
      targetLabel,
    }: { comment?: string; attachments?: SessionAsset[]; targetLabel?: string | null } = {},
    opening: Opening = {},
  ): void {
    if (key !== DRAFT) lastSelectedId = key;
    const existingItem = key === DRAFT ? undefined : session.items.find((item) => item.id === key);
    const seq = existingItem ? existingItem.seq : session.items.length + 1;
    const resolvedTarget =
      targetLabel ?? (existingItem ? itemTargetLabel(existingItem.id, shape) : shapeLabel(shape));
    const life = new AbortController();
    const field = createNoteEditor({
      comment,
      attachments,
      limits,
      strings,
      isNew: key === DRAFT,
      context: { seq, target: resolvedTarget },
      signal: life.signal,
      onHeightChange: () => {
        if (editing?.field === field) render();
      },
      onSubmit: () => {
        if (editing?.field !== field || !settleEditor({ isExplicit: true })) return;
        // From here Enter opens it again and Tab moves on to the next one.
        marks.focus(key === DRAFT ? (session.items.at(-1)?.id ?? key) : key);
      },
      onCancel: cancelEditor,
      onDelete: () => {
        closeEditor();
        removeAnnotation(key);
      },
    });
    showEditor({ key, shape, field, life }, opening);
  }

  function showEditor(next: Editing, { isKeyboard = false, isSwap = false }: Opening): void {
    closeEditor();
    closeMenu();
    forgetDiscarded();
    fading?.finish();
    dropStaying();
    editing = next;
    const { field } = next;
    setAttr(field.el, 'data-swap', isSwap);
    overlay.append(field.el);
    if (held) {
      field.add(held.files);
      dropHeld();
    }
    render();
    field.focus({ isKeyboard });
  }

  function removeAnnotation(id: string): void {
    if (lastSelectedId === id) lastSelectedId = null;
    edit(removeItem(session, id));
    surface.focus({ preventScroll: true });
  }

  function openItem(id: string, isKeyboard = false): void {
    const isSwap = editing !== null;
    if (!settleEditor()) return;
    const item = session.items.find((candidate) => candidate.id === id);
    if (!item) return;
    const content = { comment: item.comment, attachments: attachmentsOf(session, item) };
    openEditor(id, item.shape, content, { isKeyboard, isSwap });
  }

  function fadeOut(el: HTMLElement): void {
    fading?.finish();
    setAttr(el, 'inert', true);
    const fade = el.animate({ opacity: 0 }, { duration: NOTE_FADE_MS, easing: 'ease-out', fill: 'forwards' });
    const finishFade = () => {
      if (fading !== mine) return;
      fading = null;
      el.remove();
      setAttr(el, 'inert', false);
      fade.cancel();
    };
    const mine = { finish: finishFade };
    fading = mine;
    fade.onfinish = finishFade;
    fade.finished.catch(() => undefined);
  }

  function dropStaying(): void {
    staying?.remove();
    staying = null;
  }

  /** Takes the note off the picture, without a render: one that comes too early drops the pin. */
  function hideEditor({ isSwap = false } = {}): Editing | null {
    const gone = editing;
    if (!gone) return null;
    const { el } = gone.field;
    // Focus moves first: removing the focused field would send the focus to the page.
    if (el.contains(root.activeElement)) surface.focus({ preventScroll: true });
    editing = null;
    if (isSwap) {
      dropStaying();
      setAttr(el, 'inert', true);
      staying = el;
    } else fadeOut(el);
    return gone;
  }

  function closeEditor(options?: { isSwap?: boolean }): void {
    if (!editing) return;
    hideEditor(options)?.life.abort();
    render();
  }

  /** What was said about the last note, or a picture that stayed, is over as soon as the user goes on. */
  function forgetDiscarded(): void {
    discarded?.life.abort();
    discarded = null;
    if (hasPassingNotice) notify(null);
    hasPassingNotice = false;
  }

  /** Escape. What was changed can be brought back. */
  function cancelEditor(): void {
    if (!editing) return;
    const { key } = editing;
    if (editing.field.read().isChanged) {
      discarded = hideEditor();
      render();
      const action = { label: strings.note.undo, run: restoreDiscarded };
      notify({ tone: 'info', text: strings.note.discarded, action });
      hasPassingNotice = true;
    } else closeEditor();
    marks.focus(key);
  }

  function restoreDiscarded(): void {
    const back = discarded;
    if (!back) return;
    discarded = null;
    showEditor(back, {});
  }

  /** Text and decoded images arrive in one change. */
  function commit(comment: string, isSwap: boolean, isExplicit: boolean): void {
    if (!editing) return;
    const { key, shape, field } = editing;
    const { ready, pending } = field.takeImages();
    const content = { comment, attachments: ready };
    let itemId = key;
    let next: AnnotationSession;
    if (key === DRAFT) {
      next = addItem(session, { shape, ...content }, deps);
      itemId = next.items.at(-1)!.id;
      marks.rename(DRAFT, itemId);
    } else next = updateItem(session, key, content, deps);
    lastSelectedId = itemId;
    hideEditor({ isSwap })?.life.abort();
    arriving.set(itemId, pending.length);
    edit(next);
    if (isExplicit) marks.press(itemId);
    if (pending.length > 0) inBackground(land(itemId, pending), [background, landing]);
    else enrich(itemId);
  }

  /**
   * Leaving the note keeps what was typed or attached and drops an empty new pin. False when the
   * note cannot be saved as it is: then it stays open, and so must whatever wanted to follow it.
   */
  function settleEditor({ isSwap = false, isExplicit = false } = {}): boolean {
    if (!editing) return true;
    const { field } = editing;
    field.endComposition();
    const { comment, isChanged, isEmpty, isTooLong } = field.read();
    if (isChanged && isTooLong) {
      field.focus();
      return false;
    }
    if (isChanged && !isEmpty) commit(comment, isSwap, isExplicit);
    else {
      const isEmptied = isChanged && editing.key !== DRAFT;
      closeEditor({ isSwap });
      if (isEmptied) {
        notify({ tone: 'info', text: strings.note.emptied });
        hasPassingNotice = true;
      }
    }
    return true;
  }

  // --- Images from outside ------------------------------------------------------------------------

  function dropHeld(): void {
    held?.release();
    held = null;
  }

  /** Shown at once, before anything is decoded. */
  function hold(files: readonly File[]): void {
    const usable = files.filter((file) => limits.mimeTypes.includes(file.type));
    if (usable.length === 0) return notify({ tone: 'error', text: wrongType(limits, strings.images, files) });
    notify(null);
    const all = [...(held?.files ?? []), ...usable].slice(0, limits.maxPerItem);
    dropHeld();
    if (tool !== 'annotate') setTool('annotate');
    const urls = all.map((file) => URL.createObjectURL(file));
    const dismiss = iconButton('close', strings.images.dropHeld);
    dismiss.addEventListener('click', () => (dropHeld(), render()), { signal });
    const el = h(
      'div',
      { class: 'held float', role: 'status' },
      ...urls.map((src) => h('img', { src, alt: '' })),
      h('span', {}, strings.images.held(all.length)),
      dismiss,
    );
    const release = () => {
      el.remove();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
    held = { files: all, el, release };
    capsule.above.append(el);
    render();
  }

  // --- Tools and pointer ------------------------------------------------------------------------

  function setTool(next: Tool): void {
    if (!settleEditor()) return;
    closeMenu();
    crop = null;
    cropBar.remove();
    previewArrow = null;
    tool = next;
    render();
  }

  function addShape(shape: AnnotationShape, isSwap: boolean, targetLabel?: string | null): void {
    if (tool === 'annotate' || (tool === 'arrow' && shape.kind === 'arrow')) {
      openEditor(DRAFT, shape, { targetLabel }, { isSwap });
    } else if (shape.kind === 'box' && tool === 'redact') {
      edit(addRedactionMask(session, frame().id, shape.bboxPct));
    } else if (shape.kind === 'box') {
      crop = shape.bboxPct;
      overlay.append(cropBar);
      render();
      cropBar.querySelector('button')?.focus({ preventScroll: true });
    }
  }

  // `pointerdown` and `pointerup` carry fractional coordinates, `click` rounds them.
  const pointOf = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });

  surface.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || !event.isPrimary || drag || !mediaReady || sent || retake) return;
      // Keeps the focus where the code below puts it, and stops text selection while dragging.
      event.preventDefault();
      closeMenu();
      setConfirming(false);
      render();
      const start = pointOf(event);
      const hit = layout && clientPointToPct(start, layout);
      const isSwap = editing !== null;
      if (hit?.ok) {
        const startTarget =
          !event.altKey && magneticEnabled() && (tool === 'annotate' || tool === 'arrow')
            ? (options.resolveMagneticTarget?.(start) ?? null)
            : null;
        let from = hit.pointPct;
        if (tool === 'arrow' && startTarget && layout) {
          const snapped = nearestPoint(start, targetEdgeMidpoints(startTarget));
          from = clientToClampedPct(snapped, layout) ?? from;
        }
        drag = { id: event.pointerId, start, from, startTarget, moved: false, isSwap };
      }
      if (!settleEditor({ isSwap: hit?.ok ?? false })) {
        drag = null;
        return;
      }
      surface.focus({ preventScroll: true });
      if (!hit?.ok) return;
      crop = null;
      cropBar.remove();
      surface.setPointerCapture?.(event.pointerId);
      render();
    },
    { signal },
  );

  function dragArea(event: PointerEvent): { bbox: BBoxPct; w: number; h: number } | null {
    if (!drag || !layout) return null;
    const end = clampToMedia(pointOf(event), layout);
    const hit = end && clientPointToPct(end, layout);
    if (!hit?.ok) return null;
    const bbox = bboxPctFromPoints(drag.from, hit.pointPct);
    const { w, h: height } = bboxPctToClientRect(bbox, layout);
    return { bbox, w, h: height };
  }

  function arrowEndPct(event: PointerEvent): PointPct | null {
    if (!layout) return null;
    const raw = pointOf(event);
    const snapped = resolveSnapPoint(raw, event.altKey, 'edge') ?? raw;
    return clientToClampedPct(snapped, layout);
  }

  surface.addEventListener(
    'pointermove',
    (event) => {
      if (drag?.id !== event.pointerId) return;
      const { start } = drag;
      drag.moved ||= Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG_THRESHOLD_PX;
      // It would cover what is being drawn.
      if (drag.moved) dropStaying();
      if (tool === 'arrow') {
        dragBox.hidden = true;
        if (!drag.moved) return;
        const toPct = arrowEndPct(event);
        previewArrow = toPct ? { fromPct: drag.from, toPct } : null;
        render();
        return;
      }
      const area = drag.moved ? dragArea(event) : null;
      dragBox.hidden = area === null;
      if (!area || !layout) return;
      const rect = bboxPctToClientRect(area.bbox, layout);
      const origin = shell.host.getBoundingClientRect();
      dragBox.dataset.tool = tool;
      dragBox.style.transform = `translate(${rect.x - origin.x}px, ${rect.y - origin.y}px)`;
      dragBox.style.width = `${rect.w}px`;
      dragBox.style.height = `${rect.h}px`;
    },
    { signal },
  );

  function endDrag(event: PointerEvent, cancelled: boolean): void {
    if (drag?.id !== event.pointerId) return;
    const { start, from, startTarget, isSwap } = drag;
    const moved =
      drag.moved || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG_THRESHOLD_PX;
    const prevArrow = previewArrow;
    const area = tool !== 'arrow' && moved ? dragArea(event) : null;
    const toPct = tool === 'arrow' && moved ? (arrowEndPct(event) ?? prevArrow?.toPct ?? null) : null;
    drag = null;
    dragBox.hidden = true;
    previewArrow = null;
    const snappedLabel = startTarget
      ? startTarget.label?.trim() || startTarget.tagName.toLowerCase()
      : null;
    if (!cancelled && tool === 'arrow') {
      if (moved && toPct && (toPct.x !== from.x || toPct.y !== from.y)) {
        addShape({ kind: 'arrow', fromPct: from, toPct }, isSwap, snappedLabel);
      }
    } else if (!cancelled && area && area.w >= DRAG_THRESHOLD_PX && area.h >= DRAG_THRESHOLD_PX) {
      let bbox = area.bbox;
      let boxTargetLabel: string | null = null;
      if (tool === 'annotate' && !event.altKey && startTarget && magneticEnabled() && layout) {
        const endTarget = options.resolveMagneticTarget?.(pointOf(event)) ?? null;
        if (endTarget && sameRect(startTarget.rect, endTarget.rect)) {
          boxTargetLabel = snappedLabel;
          const tl = clientToClampedPct({ x: startTarget.rect.x, y: startTarget.rect.y }, layout);
          const br = clientToClampedPct(
            { x: startTarget.rect.x + startTarget.rect.w, y: startTarget.rect.y + startTarget.rect.h },
            layout,
          );
          if (tl && br) bbox = bboxPctFromPoints(tl, br);
        }
      }
      addShape({ kind: 'box', bboxPct: bbox }, isSwap, boxTargetLabel);
    } else if (!cancelled && !moved) {
      let pointPct = from;
      let pinTargetLabel: string | null = null;
      if (tool === 'annotate' && !event.altKey && startTarget && layout) {
        pinTargetLabel = snappedLabel;
        const center = {
          x: startTarget.rect.x + startTarget.rect.w / 2,
          y: startTarget.rect.y + startTarget.rect.h / 2,
        };
        pointPct = clientToClampedPct(center, layout) ?? from;
      }
      addShape({ kind: 'pin', pointPct }, isSwap, pinTargetLabel);
    }
    if (staying) fadeOut(staying);
    staying = null;
    // Without a new note the picture goes back to its place.
    render();
  }
  surface.addEventListener('pointerup', (event) => endDrag(event, false), { signal });
  surface.addEventListener('pointercancel', (event) => endDrag(event, true), { signal });

  /** The middle of the picture, or the next place beside it that has no pin yet. */
  function freePoint(): PointPct {
    const point = { x: 50, y: 50 };
    const isTaken = () =>
      session.items.some(
        ({ shape }) =>
          shape.kind === 'pin' &&
          Math.hypot(shape.pointPct.x - point.x, shape.pointPct.y - point.y) < 4,
      );
    while (isTaken() && point.x < 90) point.x += 5;
    return point;
  }
  surface.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' || event.repeat || editing) return;
      if (!mediaReady || sent || retake) return;
      if (tool === 'annotate') {
        event.preventDefault();
        openEditor(DRAFT, { kind: 'pin', pointPct: freePoint() }, {}, { isKeyboard: true });
      } else if (tool === 'arrow') {
        event.preventDefault();
        openEditor(
          DRAFT,
          { kind: 'arrow', fromPct: { x: 35, y: 50 }, toPct: { x: 65, y: 50 } },
          {},
          { isKeyboard: true },
        );
      }
    },
    { signal },
  );

  // --- Inspector popover -------------------------------------------------------------------------

  function openInspector(): void {
    if (inspector || sent || closing || retake) return;
    closeMenu();
    const life = new AbortController();
    const popover = createInspectorPopover({
      session,
      selectedId: activeInspectorItemId(),
      strings,
      signal: AbortSignal.any([signal, life.signal]),
      onClose: () => closeInspector(),
    });
    inspector = { popover, life };
    notify(null);
    capsule.above.prepend(popover.el);
    capsule.positionAbove(capsule.inspectButton);
    render();
    popover.focus();
  }

  function closeInspector(): void {
    if (!inspector) return;
    const hadFocus = inspector.popover.el.contains(root.activeElement);
    inspector.popover.destroy();
    inspector.life.abort();
    inspector = null;
    capsule.positionAbove(null);
    render();
    if (hadFocus) capsule.inspectButton?.focus({ preventScroll: true });
  }

  // --- Deterministic exports ----------------------------------------------------------------------

  type Export = {
    progress: string;
    done: string;
    needsPixels: boolean;
    /** The result contains all that the user added, not just the picture. */
    isComplete: boolean;
    /** The result contains the picture, and all of it. */
    hasPicture: boolean;
    start(onStalled: () => void): Promise<void>;
  };

  function learnFrom(error: unknown): void {
    noPicture = outOfReach(error, strings)?.text ?? noPicture;
  }

  /** Must be called synchronously from a click: `start` begins the clipboard write. */
  function runExport({ progress, done, needsPixels, isComplete, hasPicture, start }: Export): void {
    closeMenu();
    if (needsPixels && pendingFrameState !== 'idle') {
      notifyPendingBlocked();
      return;
    }
    const leavingItems = itemsKey();
    const leavingDirty = dirtyKey();
    const mine = ++exportRun;
    exporting = mine;
    const release = () => {
      if (exporting === mine) exporting = 0;
      render();
    };
    notify({ tone: 'progress', text: progress });
    const work = start(() => {
      // The write may still finish later, but the user needs the buttons back now.
      release();
      if (mine === exportRun) notify({ tone: 'error', text: strings.errors.stalled });
    });
    render();
    work.then(
      () => {
        if (isComplete) exportedDirty = leavingDirty;
        release();
        // Also when a later one is through already: the last to land is what the clipboard holds.
        notify({ tone: 'success', text: done });
        // The words of these very annotations left before, so now nothing is left behind.
        if (hasPicture && !sent && pictureOwed === leavingItems && leavingItems === itemsKey()) {
          markSent();
          void leaveAfter(NEXT_STEP_NOTICE_MS);
        }
      },
      (error: unknown) => {
        const text = describeError(error, strings, {
          pixelsMissing: needsPixels && frame().asset.kind === 'url',
        });
        learnFrom(error);
        release();
        if (mine === exportRun) notify({ tone: 'error', text });
      },
    );
  }

  /** What an export is made of. Called when the drawing starts, which can be long after the click. */
  type Source = () => AnnotationSession;

  /** Starts after pending enrichment; callers pass the promise on instead of awaiting it. */
  const prepare = (outputId: string, from: Source = () => session): Promise<PreparedOutput> =>
    settled().then(() => pluginHost.prepareOutput(outputId, from(), { signal }));
  /**
   * Every copy and download of a picture comes through here. The user can hide an area, or show one
   * again, while the picture is being drawn, and a picture of the areas from before must not leave.
   * So it is drawn anew until they are the same. Callers must hand it over without waiting for
   * anything else.
   */
  const prepareImage = async (outputId: string, from: Source = () => session) => {
    let drawn: AnnotationSession;
    let payload: OutputPayload;
    do {
      ({ payload } = await prepare(outputId, () => {
        drawn = session;
        return from();
      }));
    } while (hidesMore(session, drawn!) || hidesMore(drawn!, session));
    // An output that kept its text although the drawing failed tells why in `outgoing`.
    if (!hasImage(payload)) {
      const output = pluginHost.list('output').find(({ id }) => id === outputId);
      output?.outgoing?.(payload);
      const problem = output?.imageProblem?.();
      if (outOfReach(problem, strings)) throw problem;
    }
    return payload;
  };
  const asText = (text: Promise<string>) =>
    text.then((value) => new Blob([value], { type: 'text/plain' }));

  /** Moves on only from an output without text. Any other failure, like a redaction, stops the copy. */
  async function firstText(outputIds: readonly string[]): Promise<string> {
    for (const id of outputIds) {
      const { payload } = await prepare(id);
      if ((payload.kind === 'text' || payload.kind === 'bundle') && payload.text !== '') return payload.text;
    }
    noText = true;
    throw new UnusablePayloadError('noTextAnywhere');
  }

  function copyText(outputIds: readonly string[]): void {
    runExport({
      progress: notices.preparingText,
      done: notices.textCopied,
      needsPixels: false,
      isComplete: !hasReferences(),
      hasPicture: false,
      start: (onStalled) =>
        writeClipboard(
          'text/plain',
          asText(firstText(outputIds)),
          onStalled,
        ),
    });
  }

  function copyJson(outputId: string): void {
    runExport({
      progress: notices.preparingText,
      done: notices.jsonCopied,
      needsPixels: false,
      isComplete: !hasReferences(),
      hasPicture: false,
      start: (onStalled) =>
        writeClipboard(
          'text/plain',
          asText(prepare(outputId).then(({ payload }) => jsonOf(payload).text)),
          onStalled,
        ),
    });
  }

  function downloadJson(outputId: string): void {
    runExport({
      progress: notices.preparingText,
      done: notices.jsonDownloaded,
      needsPixels: false,
      isComplete: !hasReferences(),
      hasPicture: false,
      start: async () => {
        const { payload } = await prepare(outputId);
        const { text, filename } = jsonOf(payload);
        if (!signal.aborted) {
          downloadBlob(new Blob([text], { type: 'application/json' }), filename);
        }
      },
    });
  }

  /** Not a selected area, which is only a part of the picture. */
  const isWhole = (from: Source | undefined) => from === undefined || from === wholeImage;

  function copyImage(outputId: string, from?: Source): void {
    runExport({
      progress: notices.preparingImage,
      done: notices.imageCopied,
      needsPixels: true,
      isComplete: isWhole(from) && session.items.length === 0,
      hasPicture: isWhole(from),
      start: (onStalled) =>
        writeClipboard(
          'image/png',
          prepareImage(outputId, from).then(pngOf),
          onStalled,
        ),
    });
  }

  async function saveImage(outputId: string, from?: Source): Promise<void> {
    const blob = imageOf(await prepareImage(outputId, from));
    if (!signal.aborted) downloadBlob(blob, exportFilename('screenshot', blob.type));
  }

  function downloadImage(outputId: string, from?: Source): void {
    runExport({
      progress: notices.preparingImage,
      done: notices.imageDownloaded,
      needsPixels: true,
      isComplete: isWhole(from) && session.items.length === 0,
      hasPicture: isWhole(from),
      start: () => saveImage(outputId, from),
    });
  }

  const hasReferences = () => session.items.some((item) => item.attachmentIds !== undefined);

  /** One `prepareOutput` call feeds both halves, so the file and the text always match. */
  function downloadWithText(outputId: string): void {
    runExport({
      progress: notices.preparingBoth,
      done: hasReferences() ? notices.filesDone : notices.bothDone,
      needsPixels: true,
      isComplete: true,
      hasPicture: true,
      start: (onStalled) => {
        const parts = prepareImage(outputId).then((payload) => {
          const image = imageOf(payload);
          const kind = session.items.length > 0 ? 'annotated' : 'screenshot';
          const filename = exportFilename(kind, image.type);
          const text = withFileReference(textOf(payload), filename);
          return { files: [{ blob: image, filename }, ...referencesIn(payload)], text };
        });
        const copied = writeClipboard('text/plain', asText(parts.then(({ text }) => text)), onStalled);
        const downloaded = parts.then(({ files }) => {
          if (signal.aborted) return;
          for (const { blob, filename } of files) downloadBlob(blob, filename);
        });
        // The files must arrive even when the clipboard refuses.
        return Promise.all([downloaded, copied]).then(() => undefined);
      },
    });
  }

  function cropSession(region: BBoxPct): AnnotationSession {
    return addItem({ ...session, items: [] }, { shape: { kind: 'box', bboxPct: region }, comment: '' });
  }

  const isPartlyUnchecked = () => (frame().uninspectableRects ?? []).length > 0;

  function menuItems(): Pick<Parameters<typeof createMenu>[0], 'groups' | 'note' | 'warning'> {
    const jsonId = jsonOutput();
    const textIds = textSources(pluginHost.list('output'), {
      text: options.outputs?.text,
      send: sendId,
      screenshot: screenshotOutput(),
      json: jsonId,
    });
    const annotatedId = annotatedOutput();
    const screenshotId = screenshotOutput();
    const empty = session.items.length === 0;
    const imageBlocked = noPicture !== null || pendingFrameState !== 'idle';
    const item = (
      name: MenuItem['icon'],
      label: string,
      id: string | undefined,
      blocked: boolean,
      run: (id: string) => void,
    ): MenuItem => ({
      icon: name,
      label,
      disabled: id === undefined || blocked,
      run: () => {
        if (id !== undefined) run(id);
      },
    });
    const missing = [textIds[0], annotatedId, screenshotId].includes(undefined);
    const words = strings.menu;
    return {
      warning: isPartlyUnchecked()
        ? {
            text: strings.errors.unchecked,
            item: {
              icon: 'redact',
              label: strings.toolbar.blackOut,
              disabled: false,
              run: () => setTool('redact'),
            },
          }
        : null,
      groups: [
        [
          item('text', words.copyText, textIds[0], empty || noText, () => copyText(textIds)),
          item('comment', words.copyNumbered, annotatedId, empty || imageBlocked, copyImage),
          item('download', words.downloadWithText, annotatedId, imageBlocked, downloadWithText),
        ],
        [
          item('image', words.copyScreenshot, screenshotId, imageBlocked, (id) =>
            copyImage(id, wholeImage),
          ),
          item('download', words.downloadScreenshot, screenshotId, imageBlocked, (id) =>
            downloadImage(id, wholeImage),
          ),
          item('crop', words.select, screenshotId, imageBlocked, () => setTool('crop')),
        ],
        ...(jsonId !== undefined
          ? [
              [
                item('json', words.copyJson, jsonId, empty, copyJson),
                item('download', words.downloadJson, jsonId, empty, downloadJson),
              ],
            ]
          : []),
      ],
      note:
        pendingFrameState === 'pending'
          ? pendingText.capturing
          : pendingFrameState === 'failed'
            ? (pendingFrameError ?? pendingText.failed)
            : noPicture
              ? noPicture
              : frame().asset.kind === 'url'
                ? words.otherSite
                : empty
                  ? words.empty
                  : hasReferences()
                    ? words.noReferences(sendWording().action)
                    : missing
                      ? words.notInstalled
                      : null,
    };
  }

  function openMenu(): void {
    if (!settleEditor()) return;
    closeInspector();
    const life = new AbortController();
    const el = createMenu({ label: strings.menu.name, ...menuItems(), signal: life.signal });
    menu = { el, life };
    notify(null);
    capsule.above.prepend(el);
    capsule.positionAbove(capsule.exportButton);
    render();
    el.querySelector<HTMLButtonElement>(':scope > button:not([disabled])')?.focus({
      preventScroll: true,
    });
  }

  function closeMenu(): void {
    if (!menu) return;
    const hadFocus = menu.el.contains(root.activeElement);
    menu.life.abort();
    menu.el.remove();
    menu = null;
    capsule.positionAbove(null);
    render();
    if (hadFocus) capsule.exportButton.focus({ preventScroll: true });
  }

  for (const [label, style, run] of [
    [strings.tools.copySelected, 'btn primary', copyImage],
    [strings.tools.downloadSelected, 'btn', downloadImage],
  ] as const) {
    const button = h('button', { type: 'button', class: style }, label);
    button.addEventListener(
      'click',
      () => {
        const id = screenshotOutput();
        if (id === undefined || !crop) return;
        const region = crop;
        setTool('annotate');
        run(id, () => cropSession(region));
      },
      { signal },
    );
    cropBar.append(button);
  }

  // --- Sending ----------------------------------------------------------------------------------

  function openPreview(): void {
    if (preview || sent || closing || confirming || !mediaReady || exporting !== 0 || retake) return;
    if (pendingFrameState !== 'idle') {
      notifyPendingBlocked();
      return;
    }
    if (!settleEditor()) return;
    closeMenu();
    closeInspector();
    if (session.items.length === 0 && !isPlain(sendId)) {
      return notify({ tone: 'info', text: sendWording().addFirst });
    }
    if (sendId === undefined) return;
    notify(null);
    preview = createSendPreview({
      pluginHost,
      strings,
      getSession: (outputId) => (isPlain(outputId) ? wholeImage() : session),
      missingFrom: (outgoing) => missingFrom(outgoing, session),
      canExportPicture,
      outputId: sendId,
      ready: settled(),
      signal,
      onRedact: isPartlyUnchecked()
        ? () => {
            closePreview();
            setTool('redact');
          }
        : null,
      onOutputChange: (id) => {
        sendId = id;
        render();
      },
      onOutOfReach: learnFrom,
      onCancel: closePreview,
      onSent: (...result) => void afterSent(...result),
      onDone: () => (unfinished ? keepRest(unfinished) : void leave()),
    });
    modal.append(preview.el);
    render();
    preview.focus();
  }

  function closePreview(): void {
    preview?.close();
    preview = null;
    unfinished = null;
    render();
    focusUnlessElsewhere(surface);
  }

  /** Back to the canvas: what did not leave is still the user's work. */
  function keepRest(missing: Missing): void {
    closePreview();
    const words = sendWording();
    if (missing.what !== 'image') {
      return notify({ tone: 'success', text: words.without(nameOf(missing, strings)) });
    }
    // No tick and no time limit: something is still to do, and the notice says what.
    const menuLabel = strings.toolbar.export;
    notify({ tone: 'info', text: missing.follows ? words.imageNotYet : words.imageInMenu(menuLabel) });
    hasPassingNotice = true;
  }

  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  /** Goes to the step after a copy when that is on screen, because it covers the toolbar. */
  const tell = (notice: Notice | null) => (preview ? preview.tell(notice) : notify(notice));

  function storeSent(): void {
    if (!canStore()) return;
    const isDone = (work: Promise<unknown>) =>
      work.then(
        () => true,
        () => false,
      );
    history = 'running';
    stored = writeInOrder(pluginHost, session.scopeKey, async () => {
      const isKept = await isDone(pluginHost.pushHistory(session));
      // Even then: an older draft may lack the area that was hidden last.
      const isCleared = await isDone(pluginHost.clearDraft(session.scopeKey));
      history = isKept && isCleared ? 'done' : 'failed';
      if (closed || history === 'done') return;
      const text = sendWording().notInHistory;
      const again = () => {
        tell(null);
        storeSent();
        if (!preview) void leave();
      };
      tell({ tone: 'error', text, action: { label: notices.saveAgain, run: again } });
    });
  }

  function markSent(): void {
    sent = true;
    clearTimeout(saveTimer);
    storeSent();
  }

  async function afterSent(
    staysOpen: boolean,
    missing: Missing | null,
    withoutImage: boolean,
  ): Promise<void> {
    const { done, doneWithoutImage } = sendWording();
    unfinished = missing;
    pictureOwed = missing?.what === 'image' && !missing.follows ? itemsKey() : null;
    if (missing) {
      if (!staysOpen) keepRest(missing);
      return;
    }
    markSent();
    if (staysOpen) return render();
    closePreview();
    notify({ tone: 'success', text: withoutImage ? doneWithoutImage : done });
    await leaveAfter(typeof sendDelivery() === 'string' ? NEXT_STEP_NOTICE_MS : SENT_NOTICE_MS);
  }

  /** Leaves once the notice about what was delivered could be read. */
  async function leaveAfter(ms: number): Promise<void> {
    await wait(ms);
    if (!hasFailed()) void leave();
  }

  // As a function, because the state changes behind an `await`.
  const hasFailed = () => history === 'failed';

  /** The user is done looking at what was delivered. */
  async function leave(): Promise<void> {
    if (hasFailed()) return finish('sent', false);
    if (leaving) return;
    leaving = true;
    // A store that is quick enough needs no words, which would only flash by.
    const say = setTimeout(() => {
      tell({ tone: 'progress', text: notices.savingHistory });
    }, STORE_NOTICE_MS);
    const ask = setTimeout(() => {
      const action = { label: notices.closeUnsaved, run: () => finish('sent', false) };
      tell({ tone: 'progress', text: notices.stillSaving, action });
    }, STORE_PATIENCE_MS);
    await stored;
    clearTimeout(say);
    clearTimeout(ask);
    leaving = false;
    if (!hasFailed()) finish('sent');
  }

  // --- Closing ------------------------------------------------------------------------------------

  function setConfirming(next: boolean): void {
    if (confirming === next) return;
    confirming = next;
    render();
    if (confirming) capsule.focusConfirm();
    else focusUnlessElsewhere(surface);
  }

  async function requestClose(): Promise<void> {
    if (sent) return leave();
    if (closing || preview?.isBusy()) return;
    if (retake) {
      exitRetake();
      return;
    }
    if (preview) closePreview();
    if (!settleEditor()) return;
    closeMenu();
    closeInspector();
    if (options.confirmClose && dirtyKey() !== exportedDirty) {
      setConfirming(true);
      return;
    }
    closing = true;
    render();
    const tooSlow = new Promise<boolean>((resolve) => setTimeout(resolve, CLOSE_SAVE_LIMIT_MS, false));
    if (landing.size > 0) await Promise.race([Promise.allSettled([...landing]), tooSlow]);
    const isSaved = session.revision === savedRevision || (await Promise.race([save(), tooSlow]));
    closing = false;
    if (isSaved) finish('dismissed');
    else if (!closed) setConfirming(true);
  }

  /** Returns the write that is still running, if any. Every call gets the same one. */
  function teardown(keepDraft = true): Promise<unknown> | null {
    if (closed) return lastWrite;
    clearTimeout(saveTimer);
    let writing: Promise<unknown> | null = null;
    if (keepDraft && sent && history === 'running') writing = stored;
    if (keepDraft && !sent && canStore() && session.revision !== savedRevision) {
      // The layer is going away, so there is nobody left to show a failure to.
      writing = save();
    }
    if (!keepDraft && !sent && canStore()) {
      // In the queue, or a save that still runs would bring the discarded picture back.
      const { scopeKey } = session;
      writing = writeInOrder(pluginHost, scopeKey, () => pluginHost.clearDraft(scopeKey)).catch(
        () => undefined,
      );
    }
    lastWrite = writing && Promise.race([writing, wait(STORE_LIMIT_MS)]);
    closed = true;
    dropHeld();
    preview?.close();
    retake?.bar.destroy();
    retake?.life.abort();
    retake = null;
    inspector?.popover.destroy();
    inspector?.life.abort();
    inspector = null;
    hoverHighlight?.destroy();
    editing?.life.abort();
    discarded?.life.abort();
    menu?.life.abort();
    const hadFocus =
      shell.host.matches(':focus') ||
      shell.host.matches(':focus-within') ||
      document.activeElement === shell.host;
    shell.remove();
    if (hadFocus && returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) {
      returnFocusTo.focus({ preventScroll: true });
    }
    options.onActiveChange?.(false);
    return lastWrite;
  }

  function finish(reason: 'sent' | 'dismissed', keepDraft = true): void {
    if (closed) return;
    const writing = teardown(keepDraft);
    const report = () => options.onClose?.(sent ? 'sent' : reason);
    // Hosts take the plugins down on `onClose`, which would cut off a write that still runs.
    if (writing) void writing.then(report);
    else report();
  }

  /** Leaves the innermost layer first. */
  function back(): void {
    if (sent) return void leave();
    if (preview?.isBusy()) return;
    if (unfinished) keepRest(unfinished);
    else if (preview) closePreview();
    else if (inspector) closeInspector();
    else if (menu) closeMenu();
    else if (discarded) forgetDiscarded();
    else if (held) {
      dropHeld();
      render();
    } else if (confirming) setConfirming(false);
    else if (tool !== 'annotate') setTool('annotate');
    else void requestClose();
  }

  // --- Page level listeners -------------------------------------------------------------------------

  /** True when the shortcut was used, so that nothing else reacts to the key. */
  function runShortcut(event: KeyboardEvent): boolean {
    if (!hasMod(event) || isImeKey(event)) return false;
    if (event.key === 'Enter') {
      // Holding the keys down must not run through the preview unseen.
      if (event.repeat || confirming) return true;
      if (preview) preview.confirm();
      else openPreview();
      return true;
    }
    const direction = historyKey(event);
    if (!direction) return false;
    if (preview || sent || drag) return true;
    closeMenu();
    if (discarded && direction === 'undo') restoreDiscarded();
    else travel(direction);
    return true;
  }

  // Capture on `window` runs before dialog libraries that close on Escape from `document`.
  window.addEventListener(
    'keydown',
    (event) => {
      // RetakeBar owns its own capture-phase Space/Escape handling while active.
      if (retake) return;
      if (!isEventFor(shell.host, event)) return;
      const mine = event.composedPath().includes(shell.host);
      if (
        inspector &&
        (event.composedPath().includes(inspector.popover.el) ||
          inspector.popover.el.contains(root.activeElement))
      ) {
        if (event.key === 'Escape' && !isImeKey(event)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (!event.repeat) closeInspector();
          return;
        }
        if (wrapTab(event, inspector.popover.el, root.activeElement)) return;
        return;
      }
      if (editing) {
        const { el, handleKey } = editing.field;
        // The note answers its own keys. Tab stays with it as well, until Escape.
        const isOwn = mine || layoutMode === 'fullscreen';
        if (isOwn && wrapTab(event, el, root.activeElement)) return;
        if (event.composedPath().includes(el) || (isOwn && handleKey(event))) return;
      }
      if (event.key === 'Escape') {
        if (!mine && layoutMode === 'inline' && document.activeElement !== document.body) return;
        if (shell.host.checkVisibility?.() === false) return;
        // While composing, Escape belongs to the input method.
        if (isImeKey(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        back();
        return;
      }
      // Shortcuts of the page stay with the page unless this layer covers it.
      if ((mine || layoutMode === 'fullscreen') && runShortcut(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const last = session.items.at(-1);
      const goesBack = event.key === 'Tab' && event.shiftKey && root.activeElement === surface;
      // The newest pin is the nearest one, although the pins follow the image in the order of Tab.
      if (goesBack && !preview && last && marks.focus(last.id)) {
        event.preventDefault();
        return;
      }
      if (preview) wrapTab(event, preview.el, root.activeElement);
      else if (layoutMode === 'fullscreen') wrapTab(event, root, root.activeElement);
    },
    { capture: true, signal },
  );
  // Capture, because the layer keeps its paste events from the page.
  window.addEventListener(
    'paste',
    (event) => {
      if (preview || sent || retake || !isEventFor(shell.host, event)) return;
      const path = event.composedPath();
      if (editing && path.includes(editing.field.el)) return;
      if (!path.includes(shell.host) && (layoutMode === 'inline' || isEditable(path[0]))) return;
      const files = filesOf(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (editing) editing.field.add(files);
      else hold(files);
    },
    { capture: true, signal },
  );
  // A file dropped beside the comment would otherwise replace the page and everything in it.
  shell.host.addEventListener(
    'dragover',
    (event) => {
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = preview || sent || retake ? 'none' : 'copy';
    },
    { signal },
  );
  shell.host.addEventListener(
    'drop',
    (event) => {
      if (!hasFiles(event.dataTransfer) || event.defaultPrevented) return;
      event.preventDefault();
      if (preview || sent || retake) return;
      const files = filesOf(event.dataTransfer);
      if (editing) return editing.field.add(files);
      hold(files);
      const hit = layout && clientPointToPct({ x: event.clientX, y: event.clientY }, layout);
      if (held && hit?.ok && mediaReady) openEditor(DRAFT, { kind: 'pin', pointPct: hit.pointPct });
    },
    { signal },
  );
  /** Whether the pointer went down where a click means: done with this note. */
  let isPressedOutside = false;
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (retake) return;
      const path = event.composedPath();
      // The picture and the pins open the next note themselves, the toolbar can be moved meanwhile.
      const own =
        editing &&
        [editing.field.el, surface, marks.el, capsule.dock, ...(inspector ? [inspector.popover.el] : [])];
      isPressedOutside = own !== null && !own.some((el) => path.includes(el));
    },
    { capture: true, signal },
  );
  // On `click`, so that scrolling the page by touch leaves the note open.
  window.addEventListener('click', () => void (isPressedOutside && settleEditor()), {
    capture: true,
    signal,
  });
  window.addEventListener('resize', scheduleRender, { signal });
  // The on-screen keyboard and zooming change this one only.
  window.visualViewport?.addEventListener('resize', scheduleRender, { signal });
  window.visualViewport?.addEventListener('scroll', scheduleRender, { signal });
  if (layoutMode === 'inline' && target) {
    window.addEventListener('scroll', scheduleRender, { capture: true, passive: true, signal });
    const observer = new ResizeObserver(scheduleRender);
    observer.observe(target);
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  } else {
    shell.host.addEventListener(
      'wheel',
      (event) => {
        const scrolls = event
          .composedPath()
          .some((node) => node instanceof Element && node.matches('.payload, .composer, .inspector-body, .menu'));
        if (!scrolls) event.preventDefault();
      },
      { passive: false, signal },
    );
  }
  const rootNode = container instanceof ShadowRoot ? container.host : container;
  // A closed dialog keeps this element in the document but hides it.
  rootNode.closest('dialog')?.addEventListener('close', () => finish('dismissed'), { signal });
  shell.host.onDetached = () => finish('dismissed');

  render();
  if (options.pendingFrame) watchPendingFrame(options.pendingFrame);
  if (options.notice) notify({ tone: 'info', text: options.notice });
  if (layoutMode === 'fullscreen') surface.focus({ preventScroll: true });
  options.onActiveChange?.(true);

  let destroyed: Promise<void> | null = null;
  return {
    getSession: () => session,
    setTheme: (theme) => {
      resolvedTheme = shell.setTheme(theme);
      capsule.setTheme(resolvedTheme);
      return resolvedTheme;
    },
    destroy: () => (destroyed ??= Promise.resolve(teardown()).then(() => undefined)),
    written: () => writeInOrder(pluginHost, session.scopeKey, async () => undefined),
  };
}
