import Adw from "gi://Adw";
import Gdk from "gi://Gdk";
import Gtk from "gi://Gtk";
import {
  ACTION_MODE_NAMES,
  COMMAND_DEFINITIONS,
  KEYBINDING_FLAG_NAMES,
  SETTING_KEYS,
} from "../common/config.js";
import {
  createConflictKeybindingIndex,
  findConflictingKeybindings,
} from "../common/keybindings.js";
import { acceleratorsEqual } from "./accelerators.js";
import { button, createRowList, withSuffix } from "./widgets.js";

function addKeybinding(bindings, accelerator) {
  return bindings.some((binding) => acceleratorsEqual(binding, accelerator))
    ? bindings
    : [...bindings, accelerator];
}

function replaceKeybinding(bindings, index, accelerator) {
  return bindings.flatMap((binding, currentIndex) => {
    if (currentIndex === index) return [accelerator];
    return acceleratorsEqual(binding, accelerator) ? [] : [binding];
  });
}

function captureShortcut(parent, onDone) {
  const dialog = new Adw.Window({
    title: "Set Shortcut",
    modal: true,
    transient_for: parent,
    destroy_with_parent: true,
    default_width: 360,
    default_height: 140,
    content: new Adw.StatusPage({
      title: "Press a key combination",
      description: "Press Esc to cancel.",
    }),
  });

  const controller = new Gtk.EventControllerKey();
  controller.connect("key-pressed", (_controller, keyval, _keycode, state) => {
    if (keyval === Gdk.KEY_Escape) {
      dialog.close();
      return Gdk.EVENT_STOP;
    }

    const mods = state & Gtk.accelerator_get_default_mod_mask();
    if (!Gtk.accelerator_valid(keyval, mods)) return Gdk.EVENT_STOP;

    onDone(Gtk.accelerator_name(keyval, mods));
    dialog.close();
    return Gdk.EVENT_STOP;
  });
  dialog.add_controller(controller);
  dialog.present();
}

function createConflictChecker(settings) {
  const systemIndex = createConflictKeybindingIndex();
  const conflictIndex = {
    *[Symbol.iterator]() {
      yield* systemIndex;
      yield {
        settings,
        keys: COMMAND_DEFINITIONS.map(({ id }) => id),
        schemaId: "P7 Commands",
      };
    },
  };
  return {
    find: (accelerator, commandId) =>
      findConflictingKeybindings(
        conflictIndex,
        accelerator,
        acceleratorsEqual,
      ).filter(({ schemaId, key }) =>
        schemaId !== "P7 Commands" || key !== commandId
      ),
    subscribe: (listener) => systemIndex.subscribe(listener),
  };
}

function buildEnumRow(ui, title, subtitle, values, key) {
  const options = [...values];
  const model = new Gtk.StringList();
  for (const value of options) model.append(value);

  const row = new Adw.ComboRow({ title, subtitle, model });
  ui.sync(
    key,
    row,
    "notify::selected",
    () => ui.settings.get_string(key).trim(),
    (stored) => {
      const current = options.includes(stored.toUpperCase())
        ? stored.toUpperCase()
        : stored;
      let index = options.indexOf(current);
      if (index < 0 && /^\d+$/.test(current)) {
        index = options.push(current) - 1;
        model.append(current);
      }
      row.set_selected(Math.max(0, index));
    },
    () =>
      ui.settings.set_string(key, options[row.get_selected()] ?? options[0]),
  );
  return row;
}

function buildKeybindingGroup(ui, command, conflictChecker) {
  const { settings } = ui;
  const group = new Adw.PreferencesGroup({
    title: command.title,
    description: command.description,
  });
  const rows = createRowList(group);
  const conflictRow = new Adw.ActionRow({
    title: "Conflicting shortcuts",
    subtitle: "",
  });
  const update = (callback) =>
    settings.set_strv(command.id, callback(settings.get_strv(command.id)));
  const capture = (updateBindings) =>
    captureShortcut(
      ui.window,
      (accelerator) =>
        update((bindings) => updateBindings(bindings, accelerator)),
    );

  const refresh = () => {
    rows.clear();
    const bindings = settings.get_strv(command.id);

    bindings.forEach((binding, index) => {
      rows.add(
        withSuffix(
          new Adw.ActionRow({ title: `Shortcut ${index + 1}` }),
          new Gtk.ShortcutLabel({
            accelerator: binding,
            valign: Gtk.Align.CENTER,
          }),
          button(
            "Set",
            () =>
              capture((current, accelerator) =>
                replaceKeybinding(current, index, accelerator)
              ),
          ),
          button(
            "Remove",
            () =>
              update((current) => current.filter((_accel, i) => i !== index)),
          ),
        ),
      );
    });

    rows.add(
      withSuffix(
        new Adw.ActionRow({ title: "Add shortcut" }),
        button(
          "Add",
          () =>
            capture((current, accelerator) =>
              addKeybinding(current, accelerator)
            ),
        ),
      ),
    );

    const seen = new Set(
      bindings.flatMap((binding) =>
        conflictChecker.find(binding, command.id).map(
          ({ schemaId, key }) => `${binding} -> ${schemaId}::${key}`,
        )
      ),
    );
    if (seen.size > 0) {
      conflictRow.set_subtitle(`Already used by: ${[...seen].join(", ")}`);
      rows.add(conflictRow);
    }
  };

  refresh();
  for (const definition of COMMAND_DEFINITIONS) {
    ui.watch(definition.id, refresh);
  }
  return { group, refresh };
}

export function buildShortcutsPage(ui) {
  const conflictChecker = createConflictChecker(ui.settings);
  const refreshConflicts = [];
  ui.addSubscription(
    conflictChecker.subscribe(() => {
      for (const refresh of refreshConflicts) refresh();
    }),
  );

  const page = new Adw.PreferencesPage({
    title: "General",
    icon_name: "preferences-desktop-keyboard-shortcuts-symbolic",
  });
  const defaultsGroup = new Adw.PreferencesGroup({
    title: "Shortcut behavior",
  });
  for (
    const row of [
      [
        "Keybinding flags",
        "Meta.KeyBindingFlags for extension shortcuts",
        KEYBINDING_FLAG_NAMES,
        SETTING_KEYS.keybindingFlags,
      ],
      [
        "Action mode",
        "Shell.ActionMode for extension shortcuts",
        ACTION_MODE_NAMES,
        SETTING_KEYS.keybindingActionMode,
      ],
    ]
  ) {
    defaultsGroup.add(buildEnumRow(ui, ...row));
  }

  for (
    const [key, title, subtitle] of [
      [
        SETTING_KEYS.overrideConflictingBindings,
        "Override conflicting keybindings",
        "Automatically remove conflicting keybindings from system/shell settings and restore on disable; when off, commands with conflicts are skipped",
      ],
      [
        SETTING_KEYS.verboseLogging,
        "Verbose logging",
        "Enable extra logging for troubleshooting",
      ],
    ]
  ) {
    defaultsGroup.add(
      ui.bind(key, new Adw.SwitchRow({ title, subtitle }), "active"),
    );
  }
  page.add(defaultsGroup);

  for (const command of COMMAND_DEFINITIONS) {
    const keybindings = buildKeybindingGroup(ui, command, conflictChecker);
    page.add(keybindings.group);
    refreshConflicts.push(keybindings.refresh);
  }
  return page;
}
