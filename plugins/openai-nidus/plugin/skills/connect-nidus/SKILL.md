---
name: connect-nidus
description: Check whether the installed Nidus plugin can read the signed-in workspace and help the user complete sign-in.
---

# Connect Nidus

Use the Nidus tools included with this plugin. Do not open the desktop app, search browser sessions, ask for credentials, or configure a separate MCP server.

1. Call `nidus_overview` with no arguments. Let ChatGPT present the Nidus connection prompt if authorization is needed. Ask the user to choose the intended company and review the permissions there.
2. After authorization, retry the overview once if needed. Confirm the workspace name from a successful result. If the workspace is unexpected, stop before accessing records.
3. If the tool is missing, say that the current chat has no live Nidus tools. Direct the user to the installed Nidus plugin's connection settings. Do not claim that the user is signed out based on a missing tool.
4. If the app is connected but a specific operation is unavailable, check the granted scopes and enabled modules in the overview. Explain the missing permission or module when known. Do not request write permissions for a read-only task.

No writes are needed to verify a connection.
