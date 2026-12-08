import { access, readdir, readFile } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import {
  isIgnoredNestedRepoDirectory,
  readNestedRepoGitignoreRules,
  shouldSkipNestedRepoDirectory
} from '../project-groups/nested-repo-scan-rules'
import { splitSearchGlobPatterns } from '../../shared/file-search/text-search-glob-patterns'
import {
  buildRgArgsForQuickOpen,
  type RgArgs,
  type RgArgsOptions
} from '../../shared/quick-open/quick-open-filter'

/** rg never filters a path named on its command line, so honor exclude globs that name the subrepo. */
function isExcludedSubrepo(name: string, excludePattern: string | undefined): boolean {
  if (!excludePattern) {
    return false
  }
  return splitSearchGlobPatterns(excludePattern, 'rg').some((pattern) => {
    const bare = pattern
      .replace(/^\.\//, '')
      .replace(/^\*\*\//, '')
      .replace(/(\/\*\*)?\/?$/, '')
    return bare === name
  })
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

/** Direct children the search root's .gitignore hides that are repos of their own (e.g. sibling services
 * checked out inside a workspace); rg would skip them. Same rules as the nested-repo import scan. */
export async function findGitignoredSubrepoSearchTargets(
  rootPath: string,
  excludePattern: string | undefined
): Promise<string[]> {
  try {
    // Outside a Git repo rg applies no .gitignore, so naming subrepos would search them twice.
    if (!(await exists(join(rootPath, '.git')))) {
      return []
    }
    const dirents = await readdir(rootPath, { withFileTypes: true })
    const entries = dirents.map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isSymlink: entry.isSymbolicLink()
    }))
    const rules = await readNestedRepoGitignoreRules({
      folderPath: rootPath,
      entries,
      filesystem: {
        readDirectory: async () => entries,
        readTextFile: (path) => readFile(path, 'utf8'),
        joinPath: join,
        basename,
        hasGitMarker: () => false,
        isSelectedPathGitRepo: () => false
      },
      baseSegments: []
    })
    const candidates = entries.filter(
      ({ name, isDirectory, isSymlink }) =>
        isDirectory &&
        !isSymlink &&
        !shouldSkipNestedRepoDirectory(name, 0) &&
        isIgnoredNestedRepoDirectory(name, [name], rules) &&
        !isExcludedSubrepo(name, excludePattern)
    )
    const isRepo = await Promise.all(
      candidates.map(({ name }) => exists(join(rootPath, name, '.git')))
    )
    return candidates.filter((_, index) => isRepo[index]).map(({ name }) => name)
  } catch {
    return []
  }
}

/** Quick-open rg args rooted at '.'; when the listing hides gitignored files, ignored subrepos stay listed. */
export async function buildQuickOpenRgArgsWithSubrepos(
  opts: Omit<RgArgsOptions, 'searchRoot' | 'forceSlashSeparator'> & { subrepoRoot: string | null }
): Promise<RgArgs> {
  const args = buildRgArgsForQuickOpen({
    searchRoot: '.',
    followSymlinks: opts.followSymlinks,
    excludePathPrefixes: opts.excludePathPrefixes,
    // Normalize Windows output to forward slashes.
    forceSlashSeparator: sep === '\\'
  })
  if (opts.subrepoRoot) {
    args.primary.push(...(await findGitignoredSubrepoSearchTargets(opts.subrepoRoot, undefined)))
  }
  return args
}
