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

// Extract durable conventions locally. Never send a transcript to another model.
export function suggestProjectMemories(text: string): string[] {
  const notes = new Set<string>();
  let fenced = false;
  for (const raw of text.slice(0, 16000).split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const line = raw.replace(/^\s*(?:[-*+] |\d+\. )?/, "").replaceAll("**", "").trim();
    if (line.length < 6 || line.length > 280) continue;
    if (/password|secret|token|bearer|api[ _-]?key|credential|private key|密钥|密码|令牌|凭证|[a-z0-9_+-]{32,}/i.test(line)) continue;
    if (/\b(?:project|repository|repo|workspace|team)\s+(?:uses|requires|prefers|must|always)|^(?:always|never|convention|requirement|decision)\b|(?:项目|仓库|团队|工程).{0,16}(?:使用|采用|必须|禁止|默认|需要|约定)|^(?:约定|规范|决策|必须|禁止|默认)[：: ]?/i.test(line)) {
      notes.add(line);
      if (notes.size === 5) break;
    }
  }
  return [...notes];
}

export function addMessageToProjectMemory(projectPath: string, text: string | string[], source = "") {
  const save = pendingSave.then(async () => {
    const notes = new Set((typeof text === "string" ? [text] : text).map(value => value.trim()).filter(Boolean));
    if (!notes.size) throw new Error("Missing message text");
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
    for (const entry of entries) notes.delete(entry.content.trim());
    if (!notes.size) return "duplicate";
    await api.saveProjectGroupMemory(group.id, [
      ...entries,
      ...Array.from(notes, content => ({ id: crypto.randomUUID(), title: source, content })),
    ]);
    return "saved";
  });
  // A failed write rejects its own caller without blocking later attempts.
  pendingSave = save.then(() => {}, () => {});
  return save;
}
