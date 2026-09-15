import Adw from "gi://Adw";
import Gdk from "gi://Gdk";
import Gtk from "gi://Gtk";

export function createRowList(container) {
  const rows = [];
  return {
    add(row) {
      container.add(row);
      rows.push(row);
    },
    remove(row) {
      const index = rows.indexOf(row);
      if (index < 0) return;
      rows.splice(index, 1);
      container.remove(row);
    },
    clear() {
      for (const row of rows.splice(0)) container.remove(row);
    },
  };
}

export function button(label, clicked, properties = {}) {
  const result = new Gtk.Button({
    label,
    valign: Gtk.Align.CENTER,
    ...properties,
  });
  if (clicked) result.connect("clicked", clicked);
  return result;
}

export function withSuffix(row, ...widgets) {
  for (const widget of widgets) row.add_suffix(widget);
  return row;
}

export function showToast(window, title) {
  window.add_toast(new Adw.Toast({ title }));
}

export function buildSpinRow({
  ui,
  key,
  title,
  subtitle,
  value,
  digits,
  min,
  max,
  step,
  onChange,
}) {
  const row = new Adw.SpinRow({
    title,
    subtitle: subtitle ?? null,
    adjustment: new Gtk.Adjustment({
      lower: min,
      upper: max,
      step_increment: step,
      page_increment: step,
    }),
    digits,
    numeric: true,
  });

  if (ui && key) {
    ui.sync(
      key,
      row,
      "notify::value",
      () => ui.settings.get_int(key),
      (next) => row.set_value(next),
      () => ui.settings.set_int(key, Math.round(row.get_value())),
    );
  } else {
    row.set_value(value ?? min);
    row.connect("notify::value", () => {
      if (onChange) onChange(row.get_value());
    });
  }
  return row;
}

export function buildColorRow({ ui, title, subtitle, key }) {
  const { settings } = ui;
  const row = new Adw.EntryRow({ title, tooltip_text: subtitle ?? null });
  const colorButton = new Gtk.ColorDialogButton({
    dialog: new Gtk.ColorDialog({ with_alpha: true }),
    valign: Gtk.Align.CENTER,
  });
  row.add_suffix(colorButton);
  row.activatable_widget = colorButton;

  const defaultValue = settings.get_default_value(key).deepUnpack();
  let settingColor = false;
  const syncColor = () => {
    settingColor = true;
    const color = new Gdk.RGBA();
    if (!color.parse(row.text)) color.parse(defaultValue);
    colorButton.set_rgba(color);
    settingColor = false;
  };
  ui.bind(key, row, "text");
  row.connect("notify::text", syncColor);
  syncColor();

  colorButton.connect("notify::rgba", () => {
    if (!settingColor) row.text = colorButton.get_rgba().to_string();
  });

  return row;
}
