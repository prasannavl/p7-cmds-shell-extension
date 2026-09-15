import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import St from "gi://St";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { isModifiedArrowBinding } from "../common/config.js";
import {
  cloneRect,
  computeResizeRect,
  flipLockedEdges,
  getPointDelta,
  hasLockedEdges,
  lockResizeEdges,
  MIN_RESIZE_SIZE,
  preserveResizeAnchors,
} from "../common/window.js";
import {
  connectWhenWindowRestored,
  getCursorTracker,
  getDisplay,
  getFocusedWindow,
  getMonitorManager,
  getPointerData,
  getWindowMinSize,
  normalizeWindow,
  queueIdle,
  setResizeCursor,
  watchWindowLifetime,
} from "../shell/compat.js";

const RESIZE_STEP = 100;
const RESIZE_DELTAS = new Map([
  [Clutter.KEY_Left, { x: -RESIZE_STEP, y: 0 }],
  [Clutter.KEY_KP_Left, { x: -RESIZE_STEP, y: 0 }],
  [Clutter.KEY_Right, { x: RESIZE_STEP, y: 0 }],
  [Clutter.KEY_KP_Right, { x: RESIZE_STEP, y: 0 }],
  [Clutter.KEY_Up, { x: 0, y: -RESIZE_STEP }],
  [Clutter.KEY_KP_Up, { x: 0, y: -RESIZE_STEP }],
  [Clutter.KEY_Down, { x: 0, y: RESIZE_STEP }],
  [Clutter.KEY_KP_Down, { x: 0, y: RESIZE_STEP }],
]);
export function createWinMouseResizeCommand(
  createWidget = (properties) => new St.Widget(properties),
) {
  let session = null;
  return {
    run(config, logger, runtime, ...args) {
      if (session) {
        session.exit("keybinding");
        return;
      }
      const win = getFocusedWindow();
      if (!win) {
        logger.verboseLog("win_mouseresize: no focused window");
        return;
      }
      session = new MouseResizeSession(
        win,
        config,
        logger,
        runtime,
        getModifierMask(args.at(-1)),
        createWidget,
        () => {
          session = null;
        },
      );
      session.start();
    },
    destroy() {
      session?.end();
    },
  };
}

class MouseResizeSession {
  constructor(win, config, logger, runtime, modifierMask, createWidget, onEnd) {
    Object.assign(this, {
      win,
      logger,
      runtime,
      modifierMask,
      createWidget,
      onEnd,
    });
    this.connectedObjects = new Set([win]);
    this.indicatorConfig = config.winMouseResize;
  }

  start() {
    // Window normalization and signal setup can fail before modal setup begins.
    try {
      this.stopWatchingWindow = watchWindowLifetime(this.win, () => this.end());
      if (!this.win) return;
      this.logger.verboseLog("win_mouseresize: enter resize mode");
      const win = this.win;
      const changed = normalizeWindow(win, () => this.win === win);
      if (!this.win) return;
      if (!changed) {
        this._begin();
        return;
      }
      this.logger.verboseLog(
        "win_mouseresize: waiting for restored window before resizing",
      );
      connectWhenWindowRestored(
        this.win,
        this,
        () => this._begin(),
        () => this.end(),
      );
    } catch (error) {
      this.end();
      throw error;
    }
  }

  _begin() {
    if (!this.win) return;
    // Both immediate and post-restore startup must roll back partial resources.
    try {
      this._setup();
    } catch (error) {
      this.end();
      throw error;
    }
  }

  _setup() {
    this.cursorTracker = getCursorTracker();
    if (!this.cursorTracker) {
      this.logger.verboseLog("win_mouseresize: no cursor tracker");
      this.end();
      return;
    }
    if (!this._grabModal()) {
      this.logger.verboseLog("win_mouseresize: failed to grab modal input");
      this.end();
      return;
    }

    this.bindingOverride = this.runtime.suppressKeybindings(
      isModifiedArrowBinding,
    );
    if (!this.bindingOverride) {
      this.end();
      return;
    }

    this.edges = null;
    this.startRect = cloneRect(this.win.get_frame_rect());
    this.minSize = this._getMinSize();
    this.startPoint = this._point();
    // Shift is edge-triggered, not a held mode. Seed its state so the activation
    // key and continued hold are ignored; only a later press flips locked edges.
    this.shiftPressed = this._modifierPressed(Clutter.ModifierType.SHIFT_MASK);

    this._updateIndicator(this.startRect);
    this.cursorSet = setResizeCursor(true);
    this._connectSignals();
  }

  exit(reason) {
    if (!this.win) return;
    this.end();
    this.logger.verboseLog(`win_mouseresize: exit resize mode (${reason})`);
  }

  end() {
    if (!this.win) return;
    this.win = null;
    const sourceIds = [
      this.resizeSourceId,
      this.windowSyncSourceId,
      this.modifierWatchSourceId,
    ];
    this.resizeSourceId = 0;
    this.windowSyncSourceId = 0;
    this.modifierWatchSourceId = 0;
    let failure;
    for (
      const cleanup of [
        () => this.stopWatchingWindow?.(),
        ...sourceIds.filter(Boolean).map((id) => () => GLib.source_remove(id)),
        ...[...this.connectedObjects].map(
          (object) => () => object.disconnectObject(this),
        ),
        () => this._releaseModal(),
        () => this.indicator?.destroy(),
        () => this.cursorSet && setResizeCursor(false),
        () => this.bindingOverride?.restore(),
      ]
    ) {
      // Cleanup steps are independent: a failed one must not strand modal input
      // or prevent other resources and shortcut overrides from being released.
      try {
        cleanup();
      } catch (error) {
        failure ??= error;
      }
    }
    this.connectedObjects.clear();
    this.onEnd();
    if (failure) this.logger.error("win_mouseresize: cleanup failed", failure);
  }

  _point() {
    const { x, y } = getPointerData();
    return { x, y };
  }

  _modifierPressed(mask) {
    return (getPointerData().modifiers & mask) !== 0;
  }

  _activationModifierPressed() {
    return !this.modifierMask ||
      (getPointerData().modifiers & this.modifierMask) === this.modifierMask;
  }

  _onPointerMove() {
    if (!this.win) return false;
    const point = this._point();
    const delta = getPointDelta(this.startPoint, point);
    if (!this._lockEdges(delta, this.startPoint, this.startRect)) return true;
    this._queueResize(
      computeResizeRect(this.startRect, this.edges, delta, this.minSize),
      false,
    );
    return true;
  }

  _lockEdges(delta, point, rect) {
    this.edges = lockResizeEdges(this.edges, delta, point, rect);
    return hasLockedEdges(this.edges);
  }

  _queueResize(rect, reanchor) {
    this.pendingResize = { rect, reanchor };
    if (this.resizeSourceId) return;
    this.resizeSourceId = queueIdle(() => {
      this.resizeSourceId = 0;
      if (!this.win) return;
      const pending = this.pendingResize;
      this.pendingResize = null;

      this.anchorRequest = pending.rect;
      this.lastCorrection = null;
      if (!this._applyRect(pending.rect)) return;
      // Mutter owns the final geometry; render feedback from its actual frame.
      this._queueWindowSync();
      if (pending.reanchor) this._reanchor(this._anchorRect(), this._point());
    });
  }

  _queueWindowSync() {
    // Shell objects stay on the main thread; defer and coalesce their updates.
    if (this.windowSyncSourceId) return;
    this.windowSyncSourceId = queueIdle(() => {
      this.windowSyncSourceId = 0;
      this._syncWindowRect();
    });
  }

  _anchorRect() {
    return this.pendingResize?.rect ?? this.anchorRequest ??
      cloneRect(this.win.get_frame_rect());
  }

  _reanchor(rect, point) {
    this.startRect = rect;
    this.startPoint = point;
  }

  _pressShift() {
    if (this.shiftPressed) return false;
    // Consume the press even without edges; holding must not affect later locks.
    this.shiftPressed = true;
    const edges = flipLockedEdges(this.edges);
    if (!edges) return false;
    this.edges = edges;
    this._reanchor(this._anchorRect(), this._point());
    return true;
  }

  _syncShift() {
    const pressed = this._modifierPressed(Clutter.ModifierType.SHIFT_MASK);
    if (!pressed) this.shiftPressed = false;
    return pressed && this._pressShift();
  }

  _syncWindowRect() {
    if (!this.win) return;
    const actual = this.win.get_frame_rect();
    const corrected = preserveResizeAnchors(
      actual,
      this.anchorRequest,
      this.edges,
    );
    const correction = `${actual.x},${actual.y}:${corrected.x},${corrected.y}`;
    if (
      (corrected.x !== actual.x || corrected.y !== actual.y) &&
      correction !== this.lastCorrection
    ) {
      // A Wayland resize is only a request until the client acknowledges it.
      // Move just the frame to preserve locked edges without replacing that
      // pending size request with Mutter's still-old accepted size.
      this.lastCorrection = correction;
      if (!this._moveFrame(corrected)) return;
    }
    this._updateIndicator(this.win.get_frame_rect());
  }

  _getMinSize() {
    const { width, height } = getWindowMinSize(this.win);
    return {
      width: Math.max(MIN_RESIZE_SIZE, width),
      height: Math.max(MIN_RESIZE_SIZE, height),
    };
  }

  _applyRect({ x, y, width, height }) {
    const win = this.win;
    if (!win) return false;
    win.move_resize_frame(true, x, y, width, height);
    return this.win === win;
  }

  _moveFrame({ x, y }) {
    const win = this.win;
    if (!win) return false;
    win.move_frame(true, x, y);
    return this.win === win;
  }

  _onKeyPress(symbol) {
    if (!this.win) return Clutter.EVENT_STOP;
    if (isShift(symbol)) {
      this._pressShift();
      return Clutter.EVENT_STOP;
    }
    const delta = RESIZE_DELTAS.get(symbol);
    if (!delta) return Clutter.EVENT_PROPAGATE;

    const point = this._point();
    const rect = this._anchorRect();
    this._lockEdges(delta, point, rect);
    this._queueResize(
      computeResizeRect(rect, this.edges, delta, this.minSize),
      true,
    );
    return Clutter.EVENT_STOP;
  }

  _onKeyRelease(event) {
    if (!this.win) return Clutter.EVENT_STOP;
    if (!this._activationModifierPressed()) {
      this.exit(`event ${event.type()}`);
      return Clutter.EVENT_STOP;
    }
    const symbol = event.get_key_symbol();
    if (isShift(symbol)) {
      this.shiftPressed = false;
      return Clutter.EVENT_STOP;
    }
    return RESIZE_DELTAS.has(symbol) || symbol === Clutter.KEY_Escape
      ? Clutter.EVENT_STOP
      : Clutter.EVENT_PROPAGATE;
  }

  _grabModal() {
    const actor = this.createWidget({
      reactive: true,
      can_focus: true,
      opacity: 0,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    });
    actor.connectObject(
      "destroy",
      () => {
        this.modalActor = null;
        this.modalGrab = null;
        this.end();
      },
      "key-press-event",
      (_actor, event) => {
        const symbol = event.get_key_symbol();
        if (symbol !== Clutter.KEY_Escape) return this._onKeyPress(symbol);
        this.exit("escape");
        return Clutter.EVENT_STOP;
      },
      "key-release-event",
      (_actor, event) => this._onKeyRelease(event),
      this,
    );
    Main.uiGroup.add_child(actor);
    this.modalActor = actor;
    this.modalGrab = Main.pushModal(actor);
    if (this.modalGrab) return true;
    this._releaseModal();
    return false;
  }

  _releaseModal() {
    const actor = this.modalActor;
    const grab = this.modalGrab;
    this.modalActor = null;
    this.modalGrab = null;
    if (!actor) return;
    actor.disconnectObject(this);
    // Destroy the owned actor even if Shell rejects an already-ended grab.
    try {
      if (grab) Main.popModal(grab);
    } finally {
      actor.destroy();
    }
  }

  _updateIndicator(rect) {
    const {
      backgroundColor,
      borderColor,
      borderSize: border,
    } = this.indicatorConfig;
    if (!this.indicator) {
      this.indicator = this.createWidget({
        reactive: false,
        style:
          `background-color: ${backgroundColor};border: ${border}px solid ${borderColor};border-radius: 5px;`,
      });
      this.indicator.connectObject(
        "destroy",
        () => {
          this.indicator = null;
          this.end();
        },
        this,
      );
      this.indicator.hide();
      Main.uiGroup.add_child(this.indicator);
    }
    this.indicator.set_position(rect.x - border, rect.y - border);
    this.indicator.set_size(rect.width + border * 2, rect.height + border * 2);
    this.indicator.show();
  }

  _connectSignals() {
    const stage = global.stage;
    const workspaceManager = global.workspace_manager;
    const monitorManager = getMonitorManager();
    const display = getDisplay();
    // Signal registration is synchronous; validate its required sources once.
    if (
      !this.win ||
      ![stage, workspaceManager, monitorManager, display].every(Boolean)
    ) {
      this.end();
      return;
    }

    this._connect(
      this.win,
      "size-changed",
      () => this._queueWindowSync(),
      "position-changed",
      () => this._queueWindowSync(),
    );
    this._connect(
      this.cursorTracker,
      "position-invalidated",
      () => this._onPointerMove(),
    );
    this._connect(stage, "destroy", () => {
      this.connectedObjects.delete(stage);
      this.cursorSet = false;
      this.end();
    });
    this._connect(stage, "captured-event", (_actor, event) => {
      if (!this.win) return Clutter.EVENT_PROPAGATE;
      const type = event.type();
      if (type === Clutter.EventType.KEY_STATE && this._syncShift()) {
        return Clutter.EVENT_STOP;
      }
      if (
        (type === Clutter.EventType.KEY_RELEASE ||
          type === Clutter.EventType.KEY_STATE) &&
        !this._activationModifierPressed()
      ) {
        this.exit(`event ${type}`);
      }
      return Clutter.EVENT_PROPAGATE;
    });
    this._connectExit(
      workspaceManager,
      "workspace changed",
      "active-workspace-changed",
    );
    this._connectExit(monitorManager, "monitors changed", "monitors-changed");
    this._connectExit(
      display,
      "focus changed",
      "notify::focus-window",
      () => getFocusedWindow() !== this.win,
    );

    this.modifierWatchSourceId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT_IDLE,
      120,
      () => {
        if (!this.win) {
          this.modifierWatchSourceId = 0;
          return GLib.SOURCE_REMOVE;
        }
        if (this._activationModifierPressed()) {
          return GLib.SOURCE_CONTINUE;
        }
        this.modifierWatchSourceId = 0;
        this.exit("modifier released");
        return GLib.SOURCE_REMOVE;
      },
    );
  }

  _connectExit(object, reason, signal, shouldExit = () => true) {
    this._connect(object, signal, () => shouldExit() && this.exit(reason));
  }

  _connect(object, ...signals) {
    object.connectObject(...signals, this);
    this.connectedObjects.add(object);
  }
}

function isShift(symbol) {
  return symbol === Clutter.KEY_Shift_L || symbol === Clutter.KEY_Shift_R;
}

function getModifierMask(binding) {
  return binding.get_mask() & ~Clutter.ModifierType.SHIFT_MASK;
}
