import Adw from "gi://Adw";
import Gdk from "gi://Gdk";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Gtk from "gi://Gtk";
import {
  MAX_FULL_CONFIG_FILE_SIZE,
  normalizeFullConfig,
  USER_SETTING_KEYS,
} from "../common/config.js";
import { normalizeAcceleratorKey } from "./accelerators.js";
import {
  readFullConfig,
  replaceFullConfig,
  resetFullConfig,
} from "./config.js";
import { button, showToast } from "./widgets.js";

function requireConfigFileSize(size) {
  if (size > MAX_FULL_CONFIG_FILE_SIZE) {
    throw new Error(
      `Config file must contain at most ${MAX_FULL_CONFIG_FILE_SIZE} bytes`,
    );
  }
}

function parseFullConfigJson(text) {
  requireConfigFileSize(new TextEncoder().encode(text).length);
  // Convert untrusted JSON syntax failures into a stable UI-facing error.
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON");
  }
}

function chooseJsonFile(ui, action, title, onFile, currentName = null) {
  let chooser = new Gtk.FileChooserNative({
    title,
    transient_for: ui.window,
    modal: true,
    action,
    accept_label: action === Gtk.FileChooserAction.SAVE ? "Export" : "Import",
  });
  const filter = new Gtk.FileFilter();
  filter.set_name("JSON files");
  filter.add_mime_type("application/json");
  filter.add_pattern("*.json");
  chooser.add_filter(filter);
  if (currentName) chooser.set_current_name(currentName);
  const close = () => {
    const dialog = chooser;
    chooser = null;
    dialog?.destroy();
  };
  const release = ui.addSubscription(close);
  chooser.connect("response", (_dialog, response) => {
    // The native chooser must be released even if its accepted action fails.
    try {
      if (ui.window && chooser && response === Gtk.ResponseType.ACCEPT) {
        const file = chooser.get_file();
        if (file) onFile(file);
      }
    } finally {
      release();
      close();
    }
  });
  chooser.show();
}

function fileOperation(start, finish) {
  return new Promise((resolve, reject) => {
    start((_file, result) => {
      // GIO reports async failures in the finish method, not the start call.
      try {
        resolve(finish(result));
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function readConfigFile(file, cancellable) {
  const info = await fileOperation(
    (callback) =>
      file.query_info_async(
        Gio.FILE_ATTRIBUTE_STANDARD_SIZE,
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT,
        cancellable,
        callback,
      ),
    (result) => file.query_info_finish(result),
  );
  requireConfigFileSize(info.get_size());
  const contents = await fileOperation(
    (callback) => file.load_contents_async(cancellable, callback),
    (result) => file.load_contents_finish(result)[1],
  );
  requireConfigFileSize(contents.length);
  return parseFullConfigJson(new TextDecoder().decode(contents));
}

export function buildFullConfigPage(ui) {
  const { settings, window } = ui;
  const page = new Adw.PreferencesPage({
    title: "Full Config",
    icon_name: "document-save-symbolic",
  });
  const fileGroup = new Adw.PreferencesGroup({
    title: "Import and Export",
    description: "Transfer every P7 Commands shortcut and command setting.",
  });
  const fileRow = new Adw.ActionRow({
    title: "Full config file",
    subtitle:
      "Importing replaces the complete configuration after confirmation.",
  });
  const exportButton = button("Export…", null);
  const importButton = button("Import…", null, {
    css_classes: ["suggested-action"],
  });
  const fileActions = new Gtk.Box({ spacing: 8, valign: Gtk.Align.CENTER });
  fileActions.append(exportButton);
  fileActions.append(importButton);
  fileRow.add_suffix(fileActions);
  fileGroup.add(fileRow);

  const buffer = new Gtk.TextBuffer();
  const view = new Gtk.TextView({
    buffer,
    editable: true,
    monospace: true,
    wrap_mode: Gtk.WrapMode.NONE,
    hexpand: true,
    vexpand: true,
    left_margin: 8,
    right_margin: 8,
    top_margin: 8,
    bottom_margin: 8,
  });
  const scroller = new Gtk.ScrolledWindow({
    child: view,
    min_content_height: 320,
    hexpand: true,
    vexpand: true,
  });
  const editorGroup = new Adw.PreferencesGroup({
    title: "JSON",
    description: "Inspect or replace the complete configuration.",
  });
  const applyButton = button("Apply", null, {
    css_classes: ["suggested-action"],
  });
  const reloadButton = button("Reload", null);
  const copyButton = button("Copy", null);
  const actions = new Gtk.Box({ spacing: 8, valign: Gtk.Align.CENTER });
  actions.append(copyButton);
  actions.append(reloadButton);
  actions.append(applyButton);
  const actionsRow = new Adw.ActionRow({
    title: "Full config JSON",
    subtitle: "Apply validates all fields before changing any setting.",
  });
  actionsRow.add_suffix(actions);
  editorGroup.add(actionsRow);
  editorGroup.add(
    new Adw.PreferencesRow({ child: scroller, hexpand: true, vexpand: true }),
  );

  const resetGroup = new Adw.PreferencesGroup({ title: "Reset" });
  const resetRow = new Adw.ActionRow({
    title: "Reset all settings",
    subtitle: "Restore every P7 Commands setting to its schema default.",
  });
  const resetButton = button("Reset…", null, {
    css_classes: ["destructive-action"],
  });
  resetRow.add_suffix(resetButton);
  resetGroup.add(resetRow);

  let settingText = false;
  let dirty = false;
  const cancellable = ui.cancellable();
  const getText = () => {
    const [start, end] = buffer.get_bounds();
    return buffer.get_text(start, end, false);
  };
  const setDirty = (value) => {
    dirty = value;
    applyButton.set_sensitive(value);
    reloadButton.set_sensitive(value);
  };
  const setText = (config) => {
    settingText = true;
    buffer.set_text(JSON.stringify(config, null, 2), -1);
    settingText = false;
    setDirty(false);
  };
  const read = () => readFullConfig(settings, normalizeAcceleratorKey);
  const refresh = () => {
    if (dirty) return;
    // Invalid external settings should be reported without breaking the UI.
    try {
      setText(read());
    } catch (error) {
      showToast(window, `Config error: ${error.message}`);
    }
  };
  const apply = (config, message) => {
    if (!ui.window) return;
    const saved = replaceFullConfig(settings, config, normalizeAcceleratorKey);
    setText(saved);
    showToast(window, message);
  };

  setDirty(false);
  refresh();
  buffer.connect("changed", () => {
    if (!settingText) setDirty(true);
  });
  for (const key of USER_SETTING_KEYS) ui.watch(key, refresh);

  copyButton.connect("clicked", () => {
    Gdk.Display.get_default().get_clipboard().set(getText());
    showToast(window, "Full config copied");
  });
  reloadButton.connect("clicked", () => {
    // Reload failures belong in the preferences UI, not the GTK callback log.
    try {
      setText(read());
    } catch (error) {
      showToast(window, `Reload failed: ${error.message}`);
    }
  });
  applyButton.connect("clicked", () => {
    // Validation or transactional write failures need a user-visible result.
    try {
      apply(parseFullConfigJson(getText()), "Full config applied");
    } catch (error) {
      showToast(window, `Apply failed: ${error.message}`);
    }
  });

  const exportConfig = async (file) => {
    // File I/O and cancellation failures are contained at the async boundary.
    try {
      const contents = new TextEncoder().encode(
        `${JSON.stringify(read(), null, 2)}\n`,
      );
      requireConfigFileSize(contents.length);
      await fileOperation(
        (callback) =>
          file.replace_contents_bytes_async(
            new GLib.Bytes(contents),
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            cancellable,
            callback,
          ),
        (result) => file.replace_contents_finish(result),
      );
      if (cancellable.is_cancelled()) return;
      showToast(window, "Full config exported");
    } catch (error) {
      if (!cancellable.is_cancelled()) {
        showToast(window, `Export failed: ${error.message}`);
      }
    }
  };
  exportButton.connect("clicked", () => {
    chooseJsonFile(
      ui,
      Gtk.FileChooserAction.SAVE,
      "Export Full Config",
      (file) => void exportConfig(file),
      "p7-commands-config.json",
    );
  });

  const importConfig = async (file) => {
    // File I/O, parsing, and validation share one user-visible error boundary.
    try {
      const parsed = await readConfigFile(file, cancellable);
      if (cancellable.is_cancelled()) return;
      const result = normalizeFullConfig(parsed, normalizeAcceleratorKey);
      if (!result.ok) throw new Error(result.error);
      const config = result.value;
      const shortcuts = Object.values(config.keybindings).reduce(
        (total, bindings) => total + bindings.length,
        0,
      );
      const confirmation = new Gtk.MessageDialog({
        transient_for: window,
        destroy_with_parent: true,
        modal: true,
        text: "Import this full config?",
        secondary_text:
          `${shortcuts} shortcuts, ${config.winOptsize.scales.length} fallback scales, ` +
          `${config.winOptsize.breakpoints.length} breakpoints.`,
        buttons: Gtk.ButtonsType.NONE,
      });
      confirmation.add_button("Cancel", Gtk.ResponseType.CANCEL);
      confirmation.add_button("Import", Gtk.ResponseType.ACCEPT);
      confirmation.connect("response", (dialog, response) => {
        // Always close the confirmation if the transactional import fails.
        try {
          if (ui.window && response === Gtk.ResponseType.ACCEPT) {
            apply(config, "Full config imported");
          }
        } catch (error) {
          showToast(window, `Import failed: ${error.message}`);
        } finally {
          dialog.destroy();
        }
      });
      confirmation.present();
    } catch (error) {
      if (!cancellable.is_cancelled()) {
        showToast(window, `Import failed: ${error.message}`);
      }
    }
  };
  importButton.connect("clicked", () => {
    chooseJsonFile(
      ui,
      Gtk.FileChooserAction.OPEN,
      "Import Full Config",
      (file) => void importConfig(file),
    );
  });

  resetButton.connect("clicked", () => {
    const confirmation = new Gtk.MessageDialog({
      transient_for: window,
      destroy_with_parent: true,
      modal: true,
      text: "Reset all P7 Commands settings?",
      secondary_text:
        "This replaces every shortcut and command setting with its default.",
      buttons: Gtk.ButtonsType.NONE,
    });
    confirmation.add_button("Cancel", Gtk.ResponseType.CANCEL);
    confirmation.add_button("Reset", Gtk.ResponseType.ACCEPT);
    confirmation.connect("response", (dialog, response) => {
      if (ui.window && response === Gtk.ResponseType.ACCEPT) {
        // Locked settings make a full reset fail before any key is changed.
        try {
          resetFullConfig(settings);
          setText(read());
          showToast(window, "All settings reset");
        } catch (error) {
          showToast(window, `Reset failed: ${error.message}`);
        }
      }
      dialog.destroy();
    });
    confirmation.present();
  });

  page.add(fileGroup);
  page.add(editorGroup);
  page.add(resetGroup);
  return page;
}
