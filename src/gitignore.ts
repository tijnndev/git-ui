import { fileBaseName } from "./commitMessage";

export interface IgnoreOption {
  label: string;
  hint?: string;
  patterns: string[];
}

/** Escape a path so .gitignore matches it literally. */
export function escapePattern(path: string): string {
  return path.replace(/[\\*?[\]]/g, "\\$&").replace(/ $/, "\\ ");
}

/** Pattern for a bare name; a leading # or ! would otherwise have a special meaning. */
const namePattern = (name: string) => escapePattern(name).replace(/^[#!]/, "\\$&");

/** Folders that contain the file, deepest first: a/b/c.ts → ["a/b", "a"]. */
function parentFolders(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, parts.length - i).join("/"));
}

/** ".tsx" for app.tsx, nothing for .env or LICENSE. */
const extensionOf = (path: string) => fileBaseName(path).match(/.(\.[^.]+)$/)?.[1];

/** Keep the end of a long folder path, which is the part that tells folders apart. */
function shortFolder(folder: string): string {
  const parts = folder.split("/");
  while (parts.length > 1 && parts.join("/").length > 26) parts.shift();
  const short = parts.join("/");
  return short === folder ? `${folder}/` : `…/${short}/`;
}

/** Everything that can be ignored for the given files, in groups from narrow to broad. */
export function ignoreOptions(paths: string[]): IgnoreOption[][] {
  const [first, ...rest] = paths;
  const name = fileBaseName(first);
  const folders = parentFolders(first).filter((f) => rest.every((p) => p.startsWith(`${f}/`)));
  const ext = extensionOf(first);
  const sharedExt = ext && rest.every((p) => extensionOf(p) === ext) ? ext : undefined;

  const files: IgnoreOption[] = [{
    label: rest.length ? `These ${paths.length} files` : name,
    hint: rest.length ? undefined : "only this file",
    patterns: paths.map((p) => `/${escapePattern(p)}`),
  }];
  if (!rest.length) files.push({ label: `Every ${name}`, hint: "in any folder", patterns: [namePattern(name)] });

  return [
    files,
    folders.map((f) => ({ label: `Everything in ${shortFolder(f)}`, patterns: [`/${escapePattern(f)}/`] })),
    sharedExt ? [
      ...folders.map((f) => ({
        label: `All ${sharedExt} files in ${shortFolder(f)}`,
        patterns: [`/${escapePattern(f)}/**/*${escapePattern(sharedExt)}`],
      })),
      { label: `All ${sharedExt} files`, hint: "in any folder", patterns: [`*${escapePattern(sharedExt)}`] },
    ] : [],
  ];
}
