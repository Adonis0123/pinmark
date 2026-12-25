import type {
  AnnotationSession,
  AnnotationShape,
  BBoxPct,
  MediaLayout,
  OutputPayload,
  PluginHost,
  PointPct,
  PreparedOutput,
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
import type { NoteEditor } from './editor.js';
import { createNoteEditor } from './editor.js';
import { writeInOrder } from './draft-queue.js';
import { createHistory } from './history.js';
import { isImeKey } from './ime.js';
import { hasMod, historyKey } from './keys.js';
import { focusUnlessElsewhere, isEventFor } from './layers.js';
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
import { defaultScopeKey } from './scope.js';
import { createShell } from './shell.js';
import { stringsFor } from './strings.js';
import { filesOf, hasFiles, isEditable } from './transfer.js';
import type { TakenImages } from './tray.js';
import { wrongType } from './tray.js';
import { wordingFor } from './wording.js';

/** Shorter movements are clicks. */
const DRAG_THRESHOLD_PX = 4;
const SAVE_DELAY_MS = 400;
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

function outputIdOf(pluginHost: PluginHost, wanted: string | undefined, fallback: string) {
  const ids = pluginHost.list('output').map((plugin) => plugin.id);
  return [wanted, fallback].find((id) => id !== undefined && ids.includes(id));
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

  const returnFocusTo = document.activeElement;
  const shell = createShell(container, layoutMode);
  const { root, ui, signal } = shell;
  const strings = stringsFor(options.language);
  ui.lang = strings.locale;
  const { hints, notices } = strings;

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
  let crop: BBoxPct | null = null;
  let held: Held | null = null;
  let menu: { el: HTMLElement; life: AbortController } | null = null;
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
  let sendId = outputIdOf(pluginHost, options.outputs?.send, 'image-edit-prompt');
  const sendDelivery = () =>
    pluginHost.list('output').find(({ id }) => id === sendId)?.delivery?.();
  const sendWording = () => wordingFor(sendDelivery(), strings);
  /** Annotations that already left through an export with all they hold, as `itemsKey`. */
  let exportedItems = '';
  /** Changes when the user edits an annotation, not when enrichment arrives. */
  const itemsKey = () => session.items.map(({ id, revision }) => `${id}:${revision}`).join();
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
  /** The export menu has an entry that gives the picture. */
  const canExportPicture = () =>
    noPicture === null && (screenshotOutput() ?? annotatedOutput()) !== undefined;
  /** The screenshot shows the picture alone, so annotations are neither needed nor gone with it. */
  const isPlain = (outputId: string | undefined) =>
    outputId !== undefined && outputId === screenshotOutput();
  /** A lone box would be read as the area to crop, so the whole image travels without items. */
  const wholeImage = (): AnnotationSession => ({ ...session, items: [] });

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
  });
  const dragBox = h('div', { class: 'drag', hidden: true });
  const cropBar = h('div', { class: 'crop-bar float', role: 'group', 'aria-label': strings.tools.selected });
  const overlay = h('div');
  const capsule = createCapsule({
    signal,
    strings,
    onTool: (next) => setTool(next),
    onExport: () => (menu ? closeMenu() : openMenu()),
    onSend: () => openPreview(),
    onClose: () => void requestClose(),
    onDiscard: () => finish('dismissed', false),
    onKeep: () => setConfirming(false),
  });
  const media = layoutMode === 'fullscreen' ? createMedia() : null;
  // Screenshots fill the window exactly, so only they keep square corners.
  if (media && frame().surface.kind === 'media') shell.host.dataset.rounded = '';
  ui.append(...(media ? [h('div', { class: 'backdrop' }), media] : []), surface);
  // Last, so that it covers the capsule too.
  const modal = h('div');
  ui.append(marks.el, dragBox, overlay, capsule.dock, modal);

  function createMedia(): HTMLElement {
    const { asset, surface: meta } = frame();
    const box = h('div', { class: 'media', 'data-state': 'loading', 'data-exact': meta.kind === 'viewport' });
    const img = h('img', { alt: '', draggable: 'false' });
    const url = asset.kind === 'blob' ? URL.createObjectURL(asset.blob) : asset.url;
    if (asset.kind === 'blob') {
      signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
    }
    const settle = (state: 'ready' | 'error') => {
      box.dataset.state = state;
      mediaReady = state === 'ready';
      if (state === 'error') {
        notify({ tone: 'error', text: notices.notLoaded });
      }
      render();
    };
    img.addEventListener('load', () => settle('ready'), { signal });
    img.addEventListener('error', () => settle('error'), { signal });
    img.src = url;
    box.append(img);
    return box;
  }

  // --- Rendering ----------------------------------------------------------------------------

  const viewport = () => ({ w: window.innerWidth, h: window.innerHeight });

  function currentMarks(): Mark[] {
    const saved = session.items.map(({ id, shape, seq, comment, attachmentIds = [] }) => ({
      key: id,
      shape,
      seq,
      comment,
      images: attachmentIds.length + (arriving.get(id) ?? 0),
    }));
    if (editing?.key !== DRAFT) return saved;
    // It appears together with its note.
    const isInstant = editing.field.el.hasAttribute('data-swap');
    return [...saved, { key: DRAFT, shape: editing.shape, seq: null, comment: '', images: 0, isInstant }];
  }

  /** Little is left beside the buttons of a small window, so those texts have a short form. */
  const fitting = ({ wide, narrow }: { wide: string; narrow: string }): string =>
    viewport().w <= 600 ? narrow : wide;

  function hint(): string {
    if (sent) return sendWording().sent;
    if (!mediaReady) return fitting(media?.dataset.state === 'error' ? hints.noImage : hints.loading);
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
    const padding = Number.parseFloat(getComputedStyle(el).paddingTop) * 2;
    // Not scrollHeight, which leaves out the padding at the end.
    const needed = () =>
      [...el.children].reduce(
        (sum, part) => sum + (part instanceof HTMLElement && part.localName !== 'dialog' ? part.offsetHeight : 0),
        padding,
      );
    const most = side === 'dock' ? Math.min(height, DOCK_CONTENT + messageHeight()) : height;
    for (const step of [false, 'little', 'scarce', 'over', 'none'] as const) {
      setAttr(el, 'data-room', step);
      el.style.maxHeight = `${step === 'over' ? Math.min(room, needed()) : step === 'none' ? room : most}px`;
      // Each part is rounded.
      if (needed() <= el.offsetHeight + 1) return;
    }
  }

  function render(): void {
    if (closed) return;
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
      selectable: tool === 'annotate',
      selected: editing && editing.key !== DRAFT ? editing.key : null,
      crop,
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
      canSend: sendId !== undefined && (count > 0 || isPlain(sendId)),
      sendLabel: words.action,
      sendTitle: words.tooltip,
      menuOpen: menu !== null,
      confirm: confirming ? fitting(strings.confirm.question) : null,
    });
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

  function openEditor(
    key: string,
    shape: AnnotationShape,
    { comment = '', attachments = [] }: { comment?: string; attachments?: SessionAsset[] } = {},
    opening: Opening = {},
  ): void {
    const life = new AbortController();
    const field = createNoteEditor({
      comment,
      attachments,
      limits,
      strings,
      isNew: key === DRAFT,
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
    const finish = () => {
      if (fading !== mine) return;
      fading = null;
      el.remove();
      setAttr(el, 'inert', false);
      fade.cancel();
    };
    const mine = { finish };
    fading = mine;
    fade.onfinish = finish;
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
    tool = next;
    render();
  }

  function addShape(shape: AnnotationShape, isSwap: boolean): void {
    if (tool === 'annotate') {
      openEditor(DRAFT, shape, {}, { isSwap });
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
      if (event.button !== 0 || !event.isPrimary || drag || !mediaReady || sent) return;
      // Keeps the focus where the code below puts it, and stops text selection while dragging.
      event.preventDefault();
      closeMenu();
      setConfirming(false);
      render();
      const start = pointOf(event);
      const hit = layout && clientPointToPct(start, layout);
      const isSwap = editing !== null;
      if (hit?.ok) drag = { id: event.pointerId, start, from: hit.pointPct, moved: false, isSwap };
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

  surface.addEventListener(
    'pointermove',
    (event) => {
      if (drag?.id !== event.pointerId) return;
      const { start } = drag;
      drag.moved ||= Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG_THRESHOLD_PX;
      // It would cover what is being drawn.
      if (drag.moved) dropStaying();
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
    const { start, from, isSwap } = drag;
    const moved =
      drag.moved || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG_THRESHOLD_PX;
    const area = moved ? dragArea(event) : null;
    drag = null;
    dragBox.hidden = true;
    if (!cancelled && area && area.w >= DRAG_THRESHOLD_PX && area.h >= DRAG_THRESHOLD_PX) {
      addShape({ kind: 'box', bboxPct: area.bbox }, isSwap);
    } else if (!cancelled && !moved) {
      addShape({ kind: 'pin', pointPct: from }, isSwap);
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
      if (event.key !== 'Enter' || event.repeat || editing || tool !== 'annotate') return;
      if (!mediaReady || sent) return;
      event.preventDefault();
      openEditor(DRAFT, { kind: 'pin', pointPct: freePoint() }, {}, { isKeyboard: true });
    },
    { signal },
  );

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
    const leaving = itemsKey();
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
        if (isComplete) exportedItems = leaving;
        release();
        // Also when a later one is through already: the last to land is what the clipboard holds.
        notify({ tone: 'success', text: done });
        // The words of these very annotations left before, so now nothing is left behind.
        if (hasPicture && !sent && pictureOwed === leaving && leaving === itemsKey()) {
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

  /** Not a selected area, which is only a part of the picture. */
  const isWhole = (from: Source | undefined) => from === undefined || from === wholeImage;

  function copyImage(outputId: string, from?: Source): void {
    runExport({
      progress: notices.preparingImage,
      done: notices.imageCopied,
      needsPixels: true,
      isComplete: false,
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
      isComplete: false,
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
    const textIds = textSources(pluginHost.list('output'), {
      text: options.outputs?.text,
      send: sendId,
      screenshot: screenshotOutput(),
    });
    const annotatedId = annotatedOutput();
    const screenshotId = screenshotOutput();
    const empty = session.items.length === 0;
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
          item('comment', words.copyNumbered, annotatedId, empty || noPicture !== null, copyImage),
          item('download', words.downloadWithText, annotatedId, noPicture !== null, downloadWithText),
        ],
        [
          item('image', words.copyScreenshot, screenshotId, noPicture !== null, (id) =>
            copyImage(id, wholeImage),
          ),
          item('download', words.downloadScreenshot, screenshotId, noPicture !== null, (id) =>
            downloadImage(id, wholeImage),
          ),
          item('crop', words.select, screenshotId, noPicture !== null, () => setTool('crop')),
        ],
      ],
      note: noPicture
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
    const life = new AbortController();
    const el = createMenu({ label: strings.menu.name, ...menuItems(), signal: life.signal });
    menu = { el, life };
    notify(null);
    capsule.above.prepend(el);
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
    if (preview || sent || closing || confirming || !mediaReady || exporting !== 0) return;
    if (!settleEditor()) return;
    closeMenu();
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
    const menu = strings.toolbar.export;
    notify({ tone: 'info', text: missing.follows ? words.imageNotYet : words.imageInMenu(menu) });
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
  }

  async function requestClose(): Promise<void> {
    if (sent) return leave();
    if (closing || preview?.isBusy()) return;
    if (preview) closePreview();
    if (!settleEditor()) return;
    closeMenu();
    if (options.confirmClose && itemsKey() !== exportedItems) {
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
    editing?.life.abort();
    discarded?.life.abort();
    menu?.life.abort();
    const hadFocus = shell.host.matches(':focus') || document.activeElement === shell.host;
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
      if (!isEventFor(shell.host, event)) return;
      const mine = event.composedPath().includes(shell.host);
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
      if (preview || sent || !isEventFor(shell.host, event)) return;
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
      if (event.dataTransfer) event.dataTransfer.dropEffect = preview || sent ? 'none' : 'copy';
    },
    { signal },
  );
  shell.host.addEventListener(
    'drop',
    (event) => {
      if (!hasFiles(event.dataTransfer) || event.defaultPrevented) return;
      event.preventDefault();
      if (preview || sent) return;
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
      const path = event.composedPath();
      // The picture and the pins open the next note themselves, the toolbar can be moved meanwhile.
      const own = editing && [editing.field.el, surface, marks.el, capsule.dock];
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
          .some((node) => node instanceof Element && node.matches('.payload, .composer'));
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
  if (options.notice) notify({ tone: 'info', text: options.notice });
  if (layoutMode === 'fullscreen') surface.focus({ preventScroll: true });
  options.onActiveChange?.(true);

  let destroyed: Promise<void> | null = null;
  return {
    getSession: () => session,
    destroy: () => (destroyed ??= Promise.resolve(teardown()).then(() => undefined)),
    written: () => writeInOrder(pluginHost, session.scopeKey, async () => undefined),
  };
}
