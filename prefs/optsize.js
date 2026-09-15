import Adw from "gi://Adw";
import Gtk from "gi://Gtk";
import {
  cloneWinOptsizeConfig,
  parseWinOptsizeConfig,
  SETTING_KEYS,
} from "../common/config.js";
import { buildSpinRow, button, createRowList, showToast } from "./widgets.js";

export function getScaleIncrement(value) {
  if (value <= 1) return 0.1;
  if (value <= 512) return 8;
  if (value <= 1024) return 16;
  return 32;
}

export function normalizeScaleSpinValue(value, previousValue) {
  if (value <= 1 || Number.isInteger(value)) return value;
  return typeof previousValue === "number" && previousValue <= 1
    ? Math.max(2, Math.ceil(value))
    : Math.trunc(value);
}

function updateScaleSpinIncrements(spin, adjustment) {
  const increment = getScaleIncrement(spin.get_value());
  adjustment.set_step_increment(increment);
  adjustment.set_page_increment(increment);
}

function buildScaleRow(scale, onChange, onRemove) {
  const autoHeight = scale[1] === null;
  const updating = [false, false];
  const controls = [0, 1].map((axis) => {
    const spin = buildSpinRow({
      title: axis === 0 ? "Width" : "Height",
      value: scale[axis] ?? 0.8,
      digits: 2,
      min: 0.1,
      max: 10000,
      step: 0.1,
      onChange: (next) => {
        if (updating[axis]) return;
        updating[axis] = true;
        const value = normalizeScaleSpinValue(next, scale[axis]);
        if (value !== spin.get_value()) spin.set_value(value);
        const adjustment = spin.get_adjustment();
        updateScaleSpinIncrements(spin, adjustment);
        scale[axis] = value;
        updating[axis] = false;
        onChange();
      },
    });
    const adjustment = spin.get_adjustment();
    updateScaleSpinIncrements(spin, adjustment);
    return { spin, adjustment };
  });
  const height = controls[1];
  height.spin.set_sensitive(!autoHeight);
  const row = new Adw.ExpanderRow({ title: "Scale" });
  row.add_suffix(button("Remove", onRemove, { halign: Gtk.Align.END }));
  row.add_row(controls[0].spin);

  const autoHeightToggle = new Adw.SwitchRow({
    title: "Automatic height",
    active: autoHeight,
  });
  autoHeightToggle.connect("notify::active", () => {
    if (autoHeightToggle.get_active()) {
      scale[1] = null;
      height.spin.set_sensitive(false);
    } else {
      const value = normalizeScaleSpinValue(height.spin.get_value(), scale[1]);
      updating[1] = true;
      height.spin.set_value(value);
      updating[1] = false;
      updateScaleSpinIncrements(height.spin, height.adjustment);
      scale[1] = value;
      height.spin.set_sensitive(true);
    }
    onChange();
  });
  row.add_row(autoHeightToggle);
  row.add_row(height.spin);
  return row;
}

function buildEditableList({
  items,
  addRow,
  removeRow,
  buildRow,
  createItem,
  itemTitle,
  addTitle,
  onChange,
}) {
  const rows = [];
  const updateTitles = () => {
    rows.forEach((row, index) => {
      row.set_title(itemTitle(index));
    });
  };
  const addItem = (item) => {
    const row = buildRow(item, () => {
      const index = rows.indexOf(row);
      if (index < 0) return;
      items.splice(index, 1);
      rows.splice(index, 1);
      removeRow(row);
      updateTitles();
      onChange();
    });
    rows.push(row);
    return row;
  };

  for (const item of items) addRow(addItem(item));

  const addAction = new Adw.ActionRow({ title: addTitle });
  addAction.add_suffix(
    button(
      "Add",
      () => {
        const item = createItem();
        items.push(item);
        const row = addItem(item);
        removeRow(addAction);
        addRow(row);
        addRow(addAction);
        updateTitles();
        onChange();
      },
      { halign: Gtk.Align.END },
    ),
  );
  addRow(addAction);
  updateTitles();
}

function buildScaleList({
  scales,
  addRow,
  removeRow,
  saveConfig,
  addRowTitle = "Add scale",
}) {
  buildEditableList({
    items: scales,
    addRow,
    removeRow,
    buildRow: (scale, remove) => buildScaleRow(scale, saveConfig, remove),
    createItem: () => [0.8, 0.8],
    itemTitle: (index) => `Scale ${index + 1}`,
    addTitle: addRowTitle,
    onChange: saveConfig,
  });
}

function buildConfigGroup(ui) {
  const { settings } = ui;
  const configGroup = new Adw.PreferencesGroup();
  const rows = createRowList(configGroup);
  let jsonDirty = false;
  let settingJson = false;
  const jsonGroup = new Adw.PreferencesGroup();
  const jsonErrorRow = new Adw.ActionRow({
    title: "JSON error",
    subtitle: "",
  });
  jsonErrorRow.set_visible(false);

  const jsonBuffer = new Gtk.TextBuffer();
  const jsonView = new Gtk.TextView({
    buffer: jsonBuffer,
    editable: true,
    monospace: true,
    wrap_mode: Gtk.WrapMode.NONE,
    hexpand: true,
    vexpand: true,
  });
  const jsonScroll = new Gtk.ScrolledWindow({
    hscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
    min_content_height: 160,
    hexpand: true,
    vexpand: true,
    child: jsonView,
  });
  const jsonRow = new Adw.PreferencesRow({
    child: jsonScroll,
    hexpand: true,
    vexpand: true,
  });
  const loadConfig = () =>
    parseWinOptsizeConfig(settings.get_string(SETTING_KEYS.winOptsizeConfig));
  let config = loadConfig().value ?? cloneWinOptsizeConfig();
  const applyButton = new Gtk.Button({
    label: "Apply",
    css_classes: ["suggested-action"],
  });
  const reloadButton = new Gtk.Button({ label: "Reload" });
  const markJsonDirty = (dirty) => {
    jsonDirty = dirty;
    applyButton.set_sensitive(dirty);
    reloadButton.set_sensitive(dirty);
    jsonErrorRow.set_visible(false);
  };
  const setJsonText = (text) => {
    settingJson = true;
    jsonBuffer.set_text(text, -1);
    settingJson = false;
    markJsonDirty(false);
  };
  const getJsonText = () => {
    const [start, end] = jsonBuffer.get_bounds();
    return jsonBuffer.get_text(start, end, false);
  };
  const serializeConfig = () => JSON.stringify(config, null, 2);
  const syncJsonFromSettings = (loaded = loadConfig()) => {
    setJsonText(
      loaded.ok
        ? JSON.stringify(loaded.value, null, 2)
        : settings.get_string(SETTING_KEYS.winOptsizeConfig),
    );
    if (!loaded.ok) {
      jsonErrorRow.set_subtitle(loaded.error);
      jsonErrorRow.set_visible(true);
    }
  };
  const saveConfigNow = (syncJson = !jsonDirty) => {
    if (!ui.window) return false;
    const serialized = serializeConfig();
    // Policy locks and backend write failures must restore the saved model,
    // preserve an unapplied JSON draft, and never report success.
    try {
      if (
        settings.set_string(SETTING_KEYS.winOptsizeConfig, serialized) === false
      ) {
        throw new Error(
          "Setting could not be saved; it may be locked by policy",
        );
      }
    } catch (error) {
      render();
      showToast(ui.window, `Save failed: ${error.message}`);
      return false;
    }
    if (syncJson) setJsonText(serialized);
    return true;
  };
  const saveConfig = () => saveConfigNow();

  const buildBreakpointRow = (breakpoint, onRemove) => {
    const expander = new Adw.ExpanderRow({ title: "Breakpoint" });
    const updateSubtitle = () => {
      const height = breakpoint.maxHeight == null
        ? "any height"
        : `height ≤ ${breakpoint.maxHeight}px`;
      expander.set_subtitle(`Width ≤ ${breakpoint.maxWidth}px, ${height}`);
    };
    expander.add_suffix(button("Remove", onRemove, { halign: Gtk.Align.END }));

    const hasMaxHeight = breakpoint.maxHeight != null;
    const dimensionRow = (title, value, property) =>
      buildSpinRow({
        title,
        value,
        digits: 0,
        min: 320,
        max: 10000,
        step: 10,
        onChange: (next) => {
          breakpoint[property] = Math.round(next);
          updateSubtitle();
          saveConfig();
        },
      });
    const maxWidthRow = dimensionRow(
      "Max width",
      breakpoint.maxWidth,
      "maxWidth",
    );
    const maxHeightRow = dimensionRow(
      "Max height",
      hasMaxHeight ? breakpoint.maxHeight : 1080,
      "maxHeight",
    );
    maxHeightRow.set_sensitive(hasMaxHeight);

    const maxHeightToggle = new Adw.SwitchRow({
      title: "Limit by max height",
      active: hasMaxHeight,
    });
    maxHeightToggle.connect("notify::active", () => {
      const active = maxHeightToggle.get_active();
      breakpoint.maxHeight = active
        ? Math.round(breakpoint.maxHeight ?? 1080)
        : null;
      maxHeightRow.set_sensitive(active);
      updateSubtitle();
      saveConfig();
    });
    expander.add_row(maxWidthRow);
    expander.add_row(maxHeightToggle);
    expander.add_row(maxHeightRow);
    expander.add_row(new Adw.ActionRow({ title: "Scales" }));

    const scales = breakpoint.scales ?? [];
    breakpoint.scales = scales;
    buildScaleList({
      scales,
      addRow: (row) => expander.add_row(row),
      removeRow: (row) => row.get_parent().remove(row),
      saveConfig,
    });
    updateSubtitle();
    return expander;
  };

  const render = () => {
    rows.clear();
    const loaded = loadConfig();
    config = loaded.value ?? cloneWinOptsizeConfig();
    if (!jsonDirty) syncJsonFromSettings(loaded);

    const aspectRow = new Adw.SwitchRow({
      title: "Enable aspect-based inversion",
      subtitle: "Invert width/height for portrait screens",
      active: config.aspectBasedInversion,
    });
    aspectRow.connect("notify::active", () => {
      config.aspectBasedInversion = aspectRow.get_active();
      saveConfig();
    });
    rows.add(aspectRow);
    rows.add(
      new Adw.ActionRow({
        title: "Fallback scales",
        subtitle:
          "Used only when no breakpoint matches. Values ≤1 are relative; values >1 are pixels",
      }),
    );
    buildScaleList({
      scales: config.scales,
      addRow: rows.add,
      removeRow: rows.remove,
      saveConfig,
      addRowTitle: "Add fallback scale",
    });
    rows.add(
      new Adw.ActionRow({
        title: "Breakpoints",
        subtitle:
          "Ordered; the first matching breakpoint overrides fallback scales",
      }),
    );
    buildEditableList({
      items: config.breakpoints,
      addRow: rows.add,
      removeRow: rows.remove,
      buildRow: buildBreakpointRow,
      createItem: () => ({ maxWidth: 1920, scales: [[0.8, 0.8]] }),
      itemTitle: (index) => `Breakpoint ${index + 1}`,
      addTitle: "Add breakpoint",
      onChange: saveConfig,
    });
  };

  render();
  settings.bind_writable(
    SETTING_KEYS.winOptsizeConfig,
    configGroup,
    "sensitive",
    false,
  );
  settings.bind_writable(
    SETTING_KEYS.winOptsizeConfig,
    jsonView,
    "editable",
    false,
  );
  ui.watch(SETTING_KEYS.winOptsizeConfig, () => {
    if (
      settings.get_string(SETTING_KEYS.winOptsizeConfig) !== serializeConfig()
    ) {
      render();
    }
  });
  jsonBuffer.connect("changed", () => {
    if (!settingJson) markJsonDirty(true);
  });
  applyButton.connect("clicked", () => {
    const result = parseWinOptsizeConfig(getJsonText());
    if (!result.ok) {
      jsonErrorRow.set_subtitle(result.error);
      jsonErrorRow.set_visible(true);
      return;
    }
    config = result.value;
    if (!saveConfigNow(true)) return;
    render();
    showToast(ui.window, "Win optsize config applied");
  });
  reloadButton.connect("clicked", () => syncJsonFromSettings());

  const jsonActionsRow = new Adw.ActionRow({
    title: "JSON editor",
    subtitle: "Apply to replace the current config.",
  });
  jsonActionsRow.add_suffix(applyButton);
  jsonActionsRow.add_suffix(reloadButton);
  jsonGroup.add(jsonActionsRow);
  jsonGroup.add(jsonErrorRow);
  jsonGroup.add(jsonRow);

  const stack = new Adw.ViewStack();
  const configPage = stack.add_titled(configGroup, "config", "Config");
  configPage.set_icon_name("preferences-system-symbolic");
  const jsonPage = stack.add_titled(jsonGroup, "json", "JSON");
  jsonPage.set_icon_name("text-x-generic-symbolic");
  stack.hexpand = true;
  stack.vexpand = true;

  const switcherBar = new Adw.ViewSwitcherBar({ stack, reveal: true });
  const layout = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    hexpand: true,
    vexpand: true,
  });
  layout.append(stack);
  layout.append(switcherBar);

  const wrapperGroup = new Adw.PreferencesGroup({
    title: "Win optsize config",
  });
  wrapperGroup.add(new Adw.PreferencesRow({ child: layout, vexpand: true }));
  return wrapperGroup;
}

export function buildWinOptsizePage(ui, command) {
  const page = new Adw.PreferencesPage({
    title: command.title,
    icon_name: command.icon,
  });
  page.add(buildConfigGroup(ui));
  return page;
}
