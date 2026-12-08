export function editedFilePath(event) {
  const toolInput = event?.tool_input;
  const editedPath =
    toolInput?.file_path ?? toolInput?.filePath ?? toolInput?.path;
  if (typeof editedPath !== "string" || !editedPath.trim()) {
    throw new Error(
      "Claude PostToolUse hook did not provide an edited file path.",
    );
  }
  return editedPath;
}
