import type { ProjectMemory, ProjectMemoryEntry } from "@pi-desktop/shared";
import { api } from "./api";
import { sessionMatchesIndexProject } from "./project-archive";

export function entriesFromMemory(memory: ProjectMemory): ProjectMemoryEntry[] {
  if (memory.entries) return memory.entries;
  return memory.content.trim()
    ? [{ id: "legacy-project-memory", title: "", content: memory.content.trim() }]
    : [];
}

// Host saves replace the list. Queue read/append/save across all transcript panes.
let pendingSave = Promise.resolve();

export function addMessageToProjectMemory(projectPath: string, text: string) {
  const save = pendingSave.then(async () => {
    const content = text.trim();
    if (!content) throw new Error("Missing message text");
    const { groups } = await api.listProjectGroups();
    const group = groups.find((candidate) =>
      !candidate.remote && sessionMatchesIndexProject(
        { projectPath },
        { path: candidate.primaryPath, roots: candidate.roots },
      ),
    );
    if (!group) throw new Error("No local project owns this session");

    // Host group APIs also route legacy single-folder groups to their path record.
    const { memory } = await api.getProjectGroupMemory(group.id);
    const entries = entriesFromMemory(memory);
    if (entries.some((entry) => entry.content.trim() === content)) return "duplicate";
    await api.saveProjectGroupMemory(group.id, [
      ...entries,
      { id: crypto.randomUUID(), title: "", content },
    ]);
    return "saved";
  });
  // A failed write rejects its own caller without blocking later attempts.
  pendingSave = save.then(() => {}, () => {});
  return save;
}
