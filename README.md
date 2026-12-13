# NB Scratch Console

Run a selection, a line or a whole cell from a Jupyter notebook **in the notebook's own kernel**. The output appears in a
side **Scratch** console and is never written into the notebook: no new cells, no saved outputs, no execution counts.

Use it to check a variable, peek at a DataFrame or xarray Dataset, make a throwaway plot, or debug, the way you would with
the console in JupyterLab or RStudio. This addresses
[microsoft/vscode-jupyter#4573](https://github.com/microsoft/vscode-jupyter/issues/4573).

![NB Scratch: a notebook on the left, the Scratch console on the right showing output from code run in the same kernel](images/screenshot.png)

## Features

- **Run Selection / Line**: <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>Enter</kbd> (macOS <kbd>⇧⌥↩</kbd>) in a notebook code cell.
  With no selection, it runs the current line and moves the cursor to the next non-empty line, RStudio-style.
  Indented selections are dedented automatically.
- **Run Cell without saving output**: right-click a cell → *Run Cell in Scratch Console*.
- **Console input**: type code at the bottom of the panel. <kbd>Enter</kbd> runs it. Unfinished statements such as
  `for …:` or open brackets continue on a new line. <kbd>Shift</kbd>+<kbd>Enter</kbd> inserts a newline,
  <kbd>Ctrl/Cmd</kbd>+<kbd>Enter</kbd> always runs, and <kbd>↑</kbd>/<kbd>↓</kbd> step through history.
- **Rich output**: stdout and stderr (including tqdm progress bars), coloured tracebacks, PNG/JPEG/SVG figures, and HTML
  reprs from pandas and xarray.
- **Script + console workflow**: once the console is attached to a notebook, the same shortcut in a `.py` file sends code to
  that notebook's kernel.
- **Stop** interrupts scratch execution (or press <kbd>Ctrl</kbd>+<kbd>C</kbd> in the input box). **Clear** empties the
  console (or <kbd>Ctrl</kbd>+<kbd>L</kbd>). Click any echoed code block to copy it back into the input box.

## Requirements

- The [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter), which is installed automatically as a dependency.
- The notebook's kernel must be running. Run any cell once first.
- On first use, VS Code asks whether **NB Scratch** may access Jupyter kernels. Choose **Allow**. You can change this later with
  *Jupyter: Manage Access To Jupyter Kernels*.

## Settings

| Setting | Default | Description |
|---|---|---|
| `nbScratch.advanceCursorAfterLine` | `true` | Move to the next non-empty line after running the current line |
| `nbScratch.panelLocation` | `"beside"` | Open the console `beside` the notebook or in the `active` editor group |
| `nbScratch.maxHistoryEntries` | `200` | Maximum number of entries kept in the console |

### Changing the shortcut

Open *Preferences: Open Keyboard Shortcuts (JSON)* and add, for example:

```json
{ "key": "shift+alt+enter", "command": "-nbScratch.runSelection" },
{ "key": "ctrl+z", "command": "nbScratch.runSelection",
  "when": "editorTextFocus && notebookEditorFocused && notebookCellType == code" }
```

## Notes and limitations

- Code runs in the **same kernel** as the notebook, so variables you create or change in the console are visible to the notebook.
- ipywidgets and JavaScript-driven outputs (such as interactive Plotly) are not rendered.
- Remote (SSH / WSL / containers): the extension runs on the same host as the Jupyter extension, so install it in the remote window.

## Development

```bash
npm install
npm run compile      # or: npm run watch
npm run package      # builds nb-scratch-<version>.vsix
```

Pushing a tag `vX.Y.Z` runs the release workflow, which publishes to the VS Code Marketplace and Open VSX and attaches the `.vsix` to a GitHub release.

## License

MIT
