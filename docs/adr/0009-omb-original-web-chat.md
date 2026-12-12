# ADR 0009: separate Electron chat window (rejected)

The initial implementation reused Fyso Electron PanelWindows and opened the original OMB client
in a dedicated external window. The user clarified that the conversation must live inside a
Herdr space. This approach does not meet that requirement. Its external launch dispatch was
removed from the active Herdr Fyso profile, and its source changes were removed from this branch.

The replacement is a native WKWebView pane in the Herdr desktop app, selected by the Fyso mod.
The web page reuses OMB's existing client; it is not an Electron overlay or a new chat renderer.
