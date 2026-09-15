import Adw from "gi://Adw";
import { SETTING_KEYS } from "../common/config.js";
import { buildColorRow, buildSpinRow } from "./widgets.js";

function buildConfigGroup(ui) {
  const group = new Adw.PreferencesGroup({
    title: "Resize indicator",
    description: "Customize border and background colors for win_mouseresize.",
  });

  for (
    const [title, subtitle, key] of [
      [
        "Border color",
        "CSS color for the resize outline.",
        SETTING_KEYS.winMouseResizeBorderColor,
      ],
      [
        "Background color",
        "CSS color for the resize fill.",
        SETTING_KEYS.winMouseResizeBackgroundColor,
      ],
    ]
  ) {
    group.add(buildColorRow({ ui, title, subtitle, key }));
  }

  const [, borderRange] = ui.settings.settings_schema
    .get_key(SETTING_KEYS.winMouseResizeBorderSize).get_range().deepUnpack();
  const [min, max] = borderRange.deepUnpack();
  group.add(
    buildSpinRow({
      ui,
      key: SETTING_KEYS.winMouseResizeBorderSize,
      title: "Border size",
      subtitle: "Border thickness in pixels.",
      digits: 0,
      min,
      max,
      step: 1,
    }),
  );
  return group;
}

export function buildWinMouseResizePage(ui, command) {
  const page = new Adw.PreferencesPage({
    title: command.title,
    icon_name: command.icon,
  });
  page.add(buildConfigGroup(ui));
  return page;
}
