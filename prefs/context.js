import Gio from "gi://Gio";

export class PreferencesContext {
  constructor(window, settings) {
    this.window = window;
    this.settings = settings;
    this._cancellables = [];
    this._unsubscribers = new Set();
    // Pending I/O can retain the window after closing, delaying destroy.
    window.connect("close-request", () => {
      this.destroy();
      return false;
    });
    window.connect("destroy", () => this.destroy());
  }

  watch(key, handler) {
    const settings = this.settings;
    const id = settings.connect(`changed::${key}`, handler);
    this.addSubscription(() => settings.disconnect(id));
  }

  sync(key, control, signal, read, show, save) {
    let refreshing = false;
    const refresh = () => {
      refreshing = true;
      show(read());
      refreshing = false;
    };
    refresh();
    this.watch(key, refresh);
    control.connect(signal, () => {
      if (this.window && !refreshing) save();
    });
  }

  bind(key, control, property) {
    this.settings.bind(key, control, property, Gio.SettingsBindFlags.DEFAULT);
    return control;
  }

  cancellable() {
    const cancellable = new Gio.Cancellable();
    this._cancellables.push(cancellable);
    return cancellable;
  }

  addSubscription(callback) {
    this._unsubscribers.add(callback);
    return () => this._unsubscribers.delete(callback);
  }

  destroy() {
    if (!this.window) return;
    // Invalidate callbacks before cancellation or dialog teardown can run them.
    this.window = null;
    this.settings = null;
    for (const cancellable of this._cancellables) cancellable.cancel();
    this._cancellables = [];
    for (const unsubscribe of this._unsubscribers) unsubscribe();
    this._unsubscribers.clear();
  }
}
