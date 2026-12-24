---
name: project-brief
description: Produce an executive brief for an IT project in Nidus, covering status, owner, dates, budget, checklist progress, and linked assets.
---

# Nidus Project Brief

Use this workflow when the user asks for a status update, handoff brief, or asset breakdown on an IT project in Nidus.

## Steps

1. Call `get_project` with the project `name`, `code`, or `projectId`. If the project name is ambiguous or unknown, call `search_projects` first and pick the closest match (or ask the user to clarify if multiple projects match equally).
2. Summarize the project in a clean, scannable brief:
   - **Header:** Name, code, status, owner, schedule (`startDay` → `dueDay`), cost center, and budget.
   - **Checklist progress:** Completed vs. total tasks, listing open tasks with due dates first.
   - **Linked assets:** Count by role (`deployed`, `replaced`, `loaned`, `other`) and a table of asset tags, names, roles, and statuses.
3. If the user asks to add a task, mark a task complete, update project status, or link an asset, confirm the exact change before calling `add_project_task`, `complete_project_task`, `update_project`, or `link_asset_to_project`.
