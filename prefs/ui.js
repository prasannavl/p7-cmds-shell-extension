import { COMMAND_DEFINITIONS } from "../common/config.js";
import { PreferencesContext } from "./context.js";
import { buildFullConfigPage } from "./fullconfig.js";
import { buildWinMouseResizePage } from "./mouseresize.js";
import { buildWinOptsizePage } from "./optsize.js";
import { buildShortcutsPage } from "./shortcuts.js";

const COMMAND_PAGES = Object.freeze({
  "cmd-win-mouseresize": buildWinMouseResizePage,
  "cmd-win-optsize": buildWinOptsizePage,
});

export function fillPreferencesWindow(window, settings) {
  const ui = new PreferencesContext(window, settings);
  window.set_default_size(760, 640);
  window.add(buildShortcutsPage(ui));
  for (const command of COMMAND_DEFINITIONS) {
    const buildPage = COMMAND_PAGES[command.id];
    if (buildPage) window.add(buildPage(ui, command));
  }
  window.add(buildFullConfigPage(ui));
}
