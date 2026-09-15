import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import Meta from "gi://Meta";
import {
  acceleratorsEqual as compareAccelerators,
  createAcceleratorKeyNormalizer,
} from "../common/config.js";

export const MaximizeFlags = Meta.MaximizeFlags;

// Invalidate owned work before native teardown. Actor destruction also covers
// compositor teardown without a window's normal unmanaged signal.
export function watchWindowLifetime(win, onUnavailable) {
  // A separate owner keeps restoration/geometry disconnection independent.
  const owner = {};
  let actor = win.get_compositor_private();
  if (!actor || actor.is_destroyed()) {
    onUnavailable();
    return () => {};
  }
  const stop = () => {
    const window = win;
    const windowActor = actor;
    win = null;
    actor = null;
    // Disconnect both sources even if one fails during Shell teardown.
    try {
      window?.disconnectObject(owner);
    } finally {
      windowActor?.disconnectObject(owner);
    }
  };
  win.connectObject("unmanaged", onUnavailable, owner);
  actor.connectObject(
    "destroy",
    () => {
      // The dying actor disconnects its own signals; never access it afterwards.
      actor = null;
      onUnavailable();
    },
    owner,
  );
  return stop;
}

// Display/backend/managers belong to Shell's process, not to a command session.
export function getDisplay() {
  return global.display;
}

export function getFocusedWindow() {
  const display = getDisplay();
  if (!display) return null;
  return display.get_focus_window();
}

export function getWindowMonitor(win) {
  const display = getDisplay();
  if (!win || !display) return null;
  const monitor = win.get_monitor();
  const monitorCount = display.get_n_monitors();
  return monitor >= 0 && monitor < monitorCount ? monitor : null;
}

export function resolveTopLevelWindow(win) {
  if (!win) return null;

  let current = win;
  const seen = new Set([current]);
  while (true) {
    const parent = current.get_transient_for();
    if (!parent || seen.has(parent)) break;
    current = parent;
    seen.add(current);
  }

  return current;
}

export function getMaximizeState(metaWindow) {
  const flags = metaWindow.get_maximize_flags?.() ?? 0;
  // Meta.MaximizeFlags values are stable across the supported Shell versions.
  const hFlag = 1;
  const vFlag = 2;

  let horizontal = !!metaWindow.maximized_horizontally;
  let vertical = !!metaWindow.maximized_vertically;

  if (flags) {
    horizontal = (flags & hFlag) !== 0;
    vertical = (flags & vFlag) !== 0;
  }

  const any = horizontal || vertical;
  return { any, full: horizontal && vertical, horizontal, vertical };
}

export function isWindowMaximized(win) {
  return getMaximizeState(win).any;
}

export function isWindowFullscreen(win) {
  return win.is_fullscreen();
}

export function normalizeWindow(win, isAvailable) {
  if (!isAvailable()) return false;
  let changed = false;
  if (isWindowFullscreen(win)) {
    win.unmake_fullscreen();
    changed = true;
  }
  // Mutter may synchronously end the owner's lifetime during a state change.
  if (!isAvailable()) return changed;
  if (isWindowMaximized(win)) {
    win.unmaximize(MaximizeFlags.BOTH);
    changed = true;
  }
  return changed;
}

export function isWindowRestored(win) {
  return Boolean(win) && !isWindowFullscreen(win) && !getMaximizeState(win).any;
}

export function connectWhenWindowRestored(win, owner, onRestored, onUnmanaged) {
  let finished = false;
  const finish = (callback) => {
    if (finished) return;
    finished = true;
    win.disconnectObject(owner);
    callback();
  };
  const applyIfReady = () => {
    if (isWindowRestored(win)) finish(onRestored);
  };

  if (!win) {
    onUnmanaged();
    return;
  }

  win.connectObject(
    "size-changed",
    applyIfReady,
    "position-changed",
    applyIfReady,
    "unmanaged",
    () => finish(onUnmanaged),
    owner,
  );
  win.connectObject(
    "notify::fullscreen",
    applyIfReady,
    "notify::maximized-horizontally",
    applyIfReady,
    "notify::maximized-vertically",
    applyIfReady,
    owner,
  );
  applyIfReady();
}

export function getCursorTracker() {
  const backend = global.backend;
  if (!backend) return null;
  return "get_cursor_tracker" in backend
    ? backend.get_cursor_tracker()
    : Meta.CursorTracker.get_for_display(getDisplay());
}

export function getMonitorManager() {
  const backend = global.backend;
  return backend?.get_monitor_manager() ?? null;
}

export function setResizeCursor(active) {
  // Cursor restoration can race a graphics reset during session teardown.
  if (Meta.Cursor) {
    const display = getDisplay();
    if (!display) return false;
    const resizeCursor = Meta.Cursor.ALL_RESIZE ??
      Meta.Cursor.MOVE_OR_RESIZE_WINDOW;
    const cursor = active ? resizeCursor : Meta.Cursor.DEFAULT;
    // Mutter may reject cursor changes while its graphics state is resetting.
    try {
      display.set_cursor(cursor);
      return true;
    } catch {
      return false;
    }
  }

  const stage = global.stage;
  if (!stage) return false;
  const cursor = active
    ? Clutter.CursorType.ALL_RESIZE
    : Clutter.CursorType.DEFAULT;
  // Cursor updates can fail while Shell is shutting down or resetting graphics.
  try {
    stage.set_cursor_type(cursor);
    return true;
  } catch {
    return false;
  }
}

export function getWindowMinSize(win) {
  if (!win) return { width: 0, height: 0 };
  if (!("get_min_size" in win)) return { width: 0, height: 0 };
  const [known, width, height] = win.get_min_size();
  return known ? { width, height } : { width: 0, height: 0 };
}

export function getPointerData() {
  const [x, y, modifiers] = global.get_pointer();
  return { x, y, modifiers };
}

export const normalizeAcceleratorKey = createAcceleratorKeyNormalizer(
  Clutter,
  (keyval) => Clutter.keyval_convert_case(keyval)[0],
);

export function acceleratorsEqual(left, right) {
  return compareAccelerators(left, right, normalizeAcceleratorKey);
}

// Queue one-shot idle work; the caller owns the source ID and cancellation.
export function queueIdle(callback) {
  return GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    callback();
    return GLib.SOURCE_REMOVE;
  });
}
