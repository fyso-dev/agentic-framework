// Metadata only; issue/PR content remains text, never executable UI or instructions.
export function boardData(snapshot) {
  if (!snapshot?.project?.id || !Array.isArray(snapshot.items)) return null;
  const fields = snapshot.project.fields?.nodes ?? [];
  const groupId = snapshot.project.view?.groupByFields?.nodes?.[0]?.id;
  const status = fields.find((field) => field.id === groupId && Array.isArray(field.options))
    ?? fields.find((field) => field.name === "Status" && Array.isArray(field.options));
  const columns = (status?.options ?? []).map((option) => ({ ...option, items: [] }));
  const unassigned = { id: "unassigned", name: null, color: "GRAY", items: [] };
  let archived = 0;
  for (const raw of snapshot.items) {
    if (raw.isArchived) { archived += 1; continue; }
    const content = raw.content;
    const values = raw.fieldValues?.nodes ?? [];
    const selection = values.find((value) => value.field?.id === status?.id);
    const column = columns.find((entry) => entry.id === selection?.optionId) ?? unassigned;
    const linkedPullRequests = values.flatMap((value) => value.pullRequests?.nodes ?? []);
    column.items.push({ id: raw.id, contentId: content?.id ?? null, type: content?.__typename ?? "Restricted",
      number: content?.number ?? null, title: content?.title ?? values.find((v) => v.field?.name === "Title")?.text ?? null,
      body: content?.body ?? "", url: content?.url ?? null, repository: content?.repository?.nameWithOwner ?? null,
      repositoryId: content?.repository?.id ?? null, state: content?.state ?? null, draft: content?.isDraft === true,
      updatedAt: content?.updatedAt ?? raw.updatedAt, labels: content?.labels?.nodes ?? [], assignees: content?.assignees?.nodes ?? [],
      linkedPullRequests, fieldValues: values, statusOptionId: selection?.optionId ?? null,
      correlation: { projectId: snapshot.project.id, itemId: raw.id, contentId: content?.id ?? null,
        repositoryId: content?.repository?.id ?? null, repository: content?.repository?.nameWithOwner ?? null, number: content?.number ?? null } });
  }
  if (unassigned.items.length || !columns.length) columns.push(unassigned);
  return { id: snapshot.project.id, title: snapshot.project.title, url: snapshot.project.url,
    fetchedAt: snapshot.fetchedAt, columns, count: columns.reduce((n, column) => n + column.items.length, 0), archived,
    view: snapshot.project.view, fields, truncated: snapshot.metadataTruncated === true };
}

export function filteredBoard(board, repository = "all") {
  return board.columns.map((column) => ({ ...column, items: column.items.filter((item) => repository === "all" || item.repository === repository) }));
}

/** Fill wide panes; keep readable columns and horizontal scrolling in narrow panes. */
export function boardColumnWidth(width, count) {
  return Math.max(228, Math.floor(((Number.isFinite(width) ? width : 1200) - Math.max(0, count - 1) * 12) / Math.max(1, count)));
}
