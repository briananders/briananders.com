const path: typeof import('node:path') = require('path');

interface TsTemplateOptions {
  pageName: string;
}

/**
 * Returns the relative path from a page's script to the shared `src/ts/_modules/` folder.
 */
function modulesPath(pageName: string): string {
  const relativePath = path.posix.relative(path.posix.dirname(`/${pageName}`), '/_modules');
  // A top-level page yields a bare `_modules`, which require() would treat as a package.
  if (!relativePath.startsWith('.')) {
    return `./${relativePath}`;
  }
  return relativePath;
}

/**
 * Generates initial TypeScript client script boilerplate for a newly scaffolded page.
 */
function tsTemplate({ pageName }: TsTemplateOptions): string {
  return `const ready = require('${modulesPath(pageName)}/document-ready.ts');

ready.document(() => {

});
`;
}

module.exports = tsTemplate;
