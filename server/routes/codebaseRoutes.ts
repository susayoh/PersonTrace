import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import { getRuntimeSerpPreferences } from '../search/serpApiEngine';
import {
  getRuntimeSearxngPreferences,
  normalizeSearxngBaseUrl,
  resolveActiveSearxngUrl,
} from '../search/searxngProvider';
import { globalCacheManager } from '../services/cacheManager';
import type { AdminPasscodeService } from '../services/adminPasscode';

export interface CodebaseRoutesOptions {
  rootDir: string;
  authService: AdminPasscodeService;
}

/**
 * Registers live codebase introspection routes:
 * - GET /api/codebase/telemetry
 * - GET /api/codebase/dossier (protected via admin Bearer session token)
 */
export function registerCodebaseRoutes(app: Express, options: CodebaseRoutesOptions): void {
  const { rootDir, authService } = options;

  /**
   * GET /api/codebase/telemetry
   * Live on-disk source code introspection endpoint returning exact line counts,
   * byte sizes, character counts, and 28-line source previews for all tracked codebase files.
   */
  app.get('/api/codebase/telemetry', (_req: Request, res: Response) => {
    try {
      const allowedRootFiles = [
        'server.ts',
        'index.html',
        'package.json',
        'vite.config.ts',
        'tsconfig.json',
        'metadata.json',
      ];
      const allowedExtensions = new Set(['.ts', '.tsx', '.css', '.json', '.html']);

      const collectedRelativePaths: string[] = [];

      for (const rootFile of allowedRootFiles) {
        const fullPath = path.join(rootDir, rootFile);
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          collectedRelativePaths.push(rootFile);
        }
      }

      const walkSrcDir = (dirPath: string, relPrefix: string) => {
        if (!fs.existsSync(dirPath)) return;
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const relPath = `${relPrefix}/${entry.name}`;
          const fullPath = path.join(dirPath, entry.name);
          if (entry.isDirectory()) {
            walkSrcDir(fullPath, relPath);
          } else if (entry.isFile() && allowedExtensions.has(path.extname(entry.name))) {
            collectedRelativePaths.push(relPath);
          }
        }
      };

      walkSrcDir(path.join(rootDir, 'src'), 'src');
      walkSrcDir(path.join(rootDir, 'server'), 'server');

      const files: Record<
        string,
        {
          path: string;
          lines: number;
          chars: number;
          sizeBytes: number;
          preview: string;
        }
      > = {};

      let totalLines = 0;
      let totalChars = 0;
      let totalBytes = 0;

      for (const relPath of collectedRelativePaths) {
        const fullPath = path.join(rootDir, relPath);
        const rawContent = fs.readFileSync(fullPath, 'utf-8');
        const allLines = rawContent.split(/\r?\n/);
        const lineCount = allLines.length;
        const charCount = rawContent.length;
        const byteSize = Buffer.byteLength(rawContent, 'utf-8');
        const preview = allLines.slice(0, 28).join('\n');

        files[relPath] = {
          path: relPath,
          lines: lineCount,
          chars: charCount,
          sizeBytes: byteSize,
          preview,
        };

        totalLines += lineCount;
        totalChars += charCount;
        totalBytes += byteSize;
      }

      res.json({
        syncedAt: new Date().toISOString(),
        totalFiles: Object.keys(files).length,
        totalLines,
        totalChars,
        totalBytes,
        files,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to read codebase telemetry';
      res.status(500).json({ error: message });
    }
  });

  /**
   * GET /api/codebase/dossier
   * Dynamically generates a key-safe Markdown Executive Code Dossier snapshot
   * via live disk static-analysis across src/, server/, electron/, and root configs.
   * Supports ?detail=full (default, ~250-400 lines) and ?detail=compact (~90-130 lines).
   * Protected by server-verified admin Bearer session token (`POST /api/auth/verify`).
   */
  app.get('/api/codebase/dossier', (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const session = authService.verifyRequestAdmin(req);
      if (!session) {
        res.status(401).json({
          ok: false,
          error: 'Valid admin session required to access Executive Code Dossier.',
        });
        return;
      }

      const detailParam = String(req.query.detail || 'full').trim().toLowerCase();
      const detailMode: 'full' | 'compact' = detailParam === 'compact' ? 'compact' : 'full';
      const generatedAt = new Date().toISOString();
      const dateSlug = generatedAt.slice(0, 10);
      const filename =
        detailMode === 'compact'
          ? `persontrace-executive-code-dossier-compact-${dateSlug}.md`
          : `persontrace-executive-code-dossier-${dateSlug}.md`;

      // 1. Read package.json metadata (name, version, scripts)
      let pkgName = 'persontrace-pro';
      let pkgVersion = '1.0.2';
      let pkgScripts: Record<string, string> = {};
      const pkgPath = path.join(rootDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          const rawPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
            name?: string;
            version?: string;
            scripts?: Record<string, string>;
          };
          if (rawPkg.name) pkgName = rawPkg.name;
          if (rawPkg.version) pkgVersion = rawPkg.version;
          if (rawPkg.scripts && typeof rawPkg.scripts === 'object') {
            pkgScripts = rawPkg.scripts;
          }
        } catch {
          // fallback defaults
        }
      }

      // Helper: extract top exported symbols from a source file (capped at 8)
      const extractTopExports = (relPath: string, content: string, maxExports = 8): string[] => {
        const ext = path.extname(relPath).toLowerCase();
        if (!['.ts', '.tsx', '.js', '.cjs', '.mjs'].includes(ext)) return [];

        const symbols: string[] = [];
        const addSym = (sym: string) => {
          const clean = sym.trim();
          if (clean && !symbols.includes(clean) && symbols.length < maxExports) {
            symbols.push(clean);
          }
        };

        // Standard ES module exports: export (default) (async) function/const/let/class/type/interface/enum Name
        const esExportRe =
          /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s+([A-Za-z0-9_]+)/gm;
        let match: RegExpExecArray | null;
        while ((match = esExportRe.exec(content)) !== null) {
          addSym(match[1]);
          if (symbols.length >= maxExports) break;
        }

        // Named export lists: export { a, b as c }
        if (symbols.length < maxExports) {
          const namedBlockRe = /^\s*export\s*\{([^}]+)\}/gm;
          while ((match = namedBlockRe.exec(content)) !== null) {
            const parts = match[1].split(',');
            for (const part of parts) {
              const token = part
                .trim()
                .split(/\s+as\s+/i)
                .pop()
                ?.trim();
              if (token && /^[A-Za-z0-9_]+$/.test(token)) {
                addSym(token);
              }
            }
          }
        }

        // CommonJS / Electron main & preload introspection
        if (ext === '.cjs' || symbols.length === 0) {
          const ipcRe = /ipcMain\.handle\(\s*['"`]([^'"`]+)['"`]/g;
          while ((match = ipcRe.exec(content)) !== null) {
            addSym(`ipc:${match[1]}`);
          }
          const bridgeRe = /contextBridge\.exposeInMainWorld\(\s*['"`]([^'"`]+)['"`]/g;
          while ((match = bridgeRe.exec(content)) !== null) {
            addSym(`window.${match[1]}`);
          }
          const fnRe = /^\s*(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/gm;
          while ((match = fnRe.exec(content)) !== null) {
            addSym(match[1]);
            if (symbols.length >= maxExports) break;
          }
        }

        return symbols;
      };

      // 2. Walk disk across root, src/, server/, electron/ and collect per-file records
      const trackedExtensions = new Set([
        '.ts',
        '.tsx',
        '.js',
        '.cjs',
        '.mjs',
        '.css',
        '.json',
        '.html',
      ]);
      const codeExportExtensions = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs']);

      interface ScannedFileRecord {
        relPath: string;
        bucket: 'root' | 'src' | 'server' | 'electron';
        subGroup: string;
        lines: number;
        bytes: number;
        exports: string[];
        content: string;
      }

      const scannedFiles: ScannedFileRecord[] = [];
      const dirStats: Record<
        'root' | 'src' | 'server' | 'electron',
        { files: number; lines: number; bytes: number }
      > = {
        root: { files: 0, lines: 0, bytes: 0 },
        src: { files: 0, lines: 0, bytes: 0 },
        server: { files: 0, lines: 0, bytes: 0 },
        electron: { files: 0, lines: 0, bytes: 0 },
      };

      const resolveSubGroup = (
        relPath: string,
        bucket: 'root' | 'src' | 'server' | 'electron'
      ): string => {
        if (bucket === 'root') return 'root';
        if (bucket === 'electron') return 'electron';
        if (relPath.startsWith('src/components')) return 'src/components';
        if (relPath.startsWith('src/utils')) return 'src/utils';
        if (relPath.startsWith('src/audio')) return 'src/audio';
        if (relPath.startsWith('src/types')) return 'src/types';
        if (relPath.startsWith('server/search')) return 'server/search';
        if (relPath.startsWith('server/services')) return 'server/services';
        if (relPath.startsWith('server/routes')) return 'server/routes';
        return bucket;
      };

      const registerScannedFile = (
        relPath: string,
        fullPath: string,
        bucket: 'root' | 'src' | 'server' | 'electron'
      ) => {
        const content = fs.readFileSync(fullPath, 'utf-8');
        const lines = content.split(/\r?\n/).length;
        const bytes = Buffer.byteLength(content, 'utf-8');
        dirStats[bucket].files += 1;
        dirStats[bucket].lines += lines;
        dirStats[bucket].bytes += bytes;

        const ext = path.extname(relPath).toLowerCase();
        const exports = codeExportExtensions.has(ext)
          ? extractTopExports(relPath, content, 8)
          : [];

        scannedFiles.push({
          relPath,
          bucket,
          subGroup: resolveSubGroup(relPath, bucket),
          lines,
          bytes,
          exports,
          content,
        });
      };

      const allowedRootFiles = [
        'server.ts',
        'index.html',
        'package.json',
        'vite.config.ts',
        'tsconfig.json',
        'metadata.json',
      ];
      for (const rf of allowedRootFiles) {
        const fp = path.join(rootDir, rf);
        if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
          registerScannedFile(rf, fp, 'root');
        }
      }

      const walkBucketDir = (
        dirPath: string,
        relPrefix: string,
        bucket: 'src' | 'server' | 'electron'
      ) => {
        if (!fs.existsSync(dirPath)) return;
        const entries = fs
          .readdirSync(dirPath, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          const fullPath = path.join(dirPath, entry.name);
          const relPath = `${relPrefix}/${entry.name}`;
          if (entry.isDirectory()) {
            walkBucketDir(fullPath, relPath, bucket);
          } else if (
            entry.isFile() &&
            trackedExtensions.has(path.extname(entry.name).toLowerCase())
          ) {
            registerScannedFile(relPath, fullPath, bucket);
          }
        }
      };

      walkBucketDir(path.join(rootDir, 'src'), 'src', 'src');
      walkBucketDir(path.join(rootDir, 'server'), 'server', 'server');
      walkBucketDir(path.join(rootDir, 'electron'), 'electron', 'electron');

      const totalFiles =
        dirStats.root.files + dirStats.src.files + dirStats.server.files + dirStats.electron.files;
      const totalLines =
        dirStats.root.lines + dirStats.src.lines + dirStats.server.lines + dirStats.electron.lines;
      const totalBytes =
        dirStats.root.bytes + dirStats.src.bytes + dirStats.server.bytes + dirStats.electron.bytes;

      // 3. Parse Live Express Route Table directly from route-bearing files on disk
      interface ParsedExpressRoute {
        method: string;
        routePath: string;
        sourceFile: string;
        lineNumber: number;
        handlerContext: string;
      }

      const routeSourceCandidates = [
        'server.ts',
        'server/routes/codebaseRoutes.ts',
        'server/search/pipeline.ts',
        'server/search/serpApiEngine.ts',
        'src/audio/audioServerRoutes.ts',
      ];

      const parsedRoutes: ParsedExpressRoute[] = [];
      for (const candidateRel of routeSourceCandidates) {
        const fileRec = scannedFiles.find((f) => f.relPath === candidateRel);
        if (!fileRec) continue;
        const lines = fileRec.content.split(/\r?\n/);

        let currentEnclosingFn =
          candidateRel === 'server.ts' ? 'server.ts (top-level Express app)' : candidateRel;
        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx];
          const fnHeaderMatch = line.match(
            /export\s+(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/
          );
          if (fnHeaderMatch?.[1]) {
            currentEnclosingFn = `${fnHeaderMatch[1]}()`;
          }

          const routeMatch = line.match(
            /\bapp\.(get|post|put|delete|patch|all)\(\s*['"`]([^'"`]+)['"`]/
          );
          if (routeMatch) {
            const method = routeMatch[1].toUpperCase();
            const routePath = routeMatch[2];
            if (routePath === '*') continue;

            let commentSummary = '';
            for (let back = 1; back <= 6 && idx - back >= 0; back++) {
              const prevLine = lines[idx - back].trim();
              if (
                prevLine.startsWith('//') ||
                (prevLine.startsWith('*') && !prevLine.startsWith('*/'))
              ) {
                const cleaned = prevLine
                  .replace(/^\/\/+\s*/, '')
                  .replace(/^\*+\s*/, '')
                  .trim();
                if (
                  cleaned &&
                  !cleaned.startsWith('GET ') &&
                  !cleaned.startsWith('POST ') &&
                  !cleaned.startsWith('DELETE ') &&
                  cleaned.length > 8
                ) {
                  commentSummary = cleaned;
                  break;
                }
              }
            }

            parsedRoutes.push({
              method,
              routePath,
              sourceFile: `${candidateRel}:L${idx + 1}`,
              lineNumber: idx + 1,
              handlerContext: commentSummary
                ? `${currentEnclosingFn} — ${commentSummary.slice(0, 88)}`
                : currentEnclosingFn,
            });
          }
        }
      }

      // 4. Parse Live Electron Architecture & IPC Table directly from electron/main.cjs & electron/preload.cjs
      const electronMainRec = scannedFiles.find((f) => f.relPath === 'electron/main.cjs');
      const electronPreloadRec = scannedFiles.find((f) => f.relPath === 'electron/preload.cjs');
      const mainContent = electronMainRec?.content || '';
      const preloadContent = electronPreloadRec?.content || '';

      const usesDynamicFindFreePort = /function\s+findFreePort\b/.test(mainContent);
      const healthPollIntervalMatch = mainContent.match(
        /HEALTH_POLL_INTERVAL_MS\s*=\s*(\d+)/
      );
      const healthPollTimeoutMatch = mainContent.match(
        /HEALTH_POLL_TIMEOUT_MS\s*=\s*(\d+)/
      );
      const maxIpcBytesMatch = mainContent.match(
        /MAX_IPC_FILE_BYTES\s*=\s*([^\n;]+)/
      );
      const folderConcurrencyMatch = mainContent.match(
        /FOLDER_READ_CONCURRENCY\s*=\s*(\d+)/
      );

      const companionWindowNames: string[] = [];
      const companionBlockMatch = mainContent.match(
        /COMPANION_WINDOW_NAMES\s*=\s*new\s+Set\(\[([\s\S]*?)\]\)/
      );
      if (companionBlockMatch?.[1]) {
        const nameRe = /['"`]([^'"`]+)['"`]/g;
        let m: RegExpExecArray | null;
        while ((m = nameRe.exec(companionBlockMatch[1])) !== null) {
          companionWindowNames.push(m[1]);
        }
      }

      const webPreferencesFlags: string[] = [];
      const webPrefMatch = mainContent.match(
        /webPreferences:\s*\{([\s\S]*?)\}/
      );
      if (webPrefMatch?.[1]) {
        const propRe = /([A-Za-z0-9_]+)\s*:\s*([^\n,}]+)/g;
        let m: RegExpExecArray | null;
        while ((m = propRe.exec(webPrefMatch[1])) !== null) {
          webPreferencesFlags.push(`${m[1]}: ${m[2].trim()}`);
        }
      }

      const ipcMainHandlers: Array<{ channel: string; line: number }> = [];
      if (mainContent) {
        const mainLines = mainContent.split(/\r?\n/);
        mainLines.forEach((ln, idx) => {
          const m = ln.match(/ipcMain\.handle\(\s*['"`]([^'"`]+)['"`]/);
          if (m?.[1]) {
            ipcMainHandlers.push({ channel: m[1], line: idx + 1 });
          }
        });
      }

      const preloadExposedMethods: Array<{ prop: string; target: string }> = [];
      if (preloadContent) {
        const preloadLines = preloadContent.split(/\r?\n/);
        for (const ln of preloadLines) {
          const propMatch = ln.match(
            /^\s*([A-Za-z0-9_]+)\s*:\s*(true|false|\([^)]*\)\s*=>\s*[^\n,]+)/
          );
          if (propMatch?.[1]) {
            preloadExposedMethods.push({
              prop: `window.persontraceDesktop.${propMatch[1]}`,
              target: propMatch[2].trim(),
            });
          }
        }
      }

      // 5. Key-safe boolean configuration flags (NEVER output raw secret key values)
      const isEnvKeyConfigured = (envName: string, placeholder: string): boolean => {
        const val = String(process.env[envName] || '').trim();
        return Boolean(val && val !== placeholder);
      };
      const searxngPrefs = getRuntimeSearxngPreferences();
      const serpPrefs = getRuntimeSerpPreferences();
      const activeSearxngUrl = resolveActiveSearxngUrl(req);
      const envFlags = {
        SEARXNG_URL: Boolean(normalizeSearxngBaseUrl(process.env.SEARXNG_URL)),
        ACTIVE_SEARXNG_INSTANCE: Boolean(activeSearxngUrl),
        YOUTUBE_API_KEY: isEnvKeyConfigured('YOUTUBE_API_KEY', 'MY_YOUTUBE_API_KEY'),
        GEMINI_API_KEY: isEnvKeyConfigured('GEMINI_API_KEY', 'MY_GEMINI_API_KEY'),
        SERPER_API_KEY: isEnvKeyConfigured('SERPER_API_KEY', 'MY_SERPER_API_KEY'),
        SERPAPI_KEY: isEnvKeyConfigured('SERPAPI_KEY', 'MY_SERPAPI_KEY'),
        IMGBB_API_KEY: isEnvKeyConfigured('IMGBB_API_KEY', 'MY_IMGBB_API_KEY'),
      };

      // 6. Cache telemetry
      const cacheStatus = globalCacheManager.getStatus();

      // Build Section 1: Header & Workspace Telemetry
      const subGroupOrder = [
        'src/components',
        'src/utils',
        'src/audio',
        'src/types',
        'src',
        'server/routes',
        'server/search',
        'server/services',
        'electron',
        'root',
      ];
      const subGroupStats = subGroupOrder
        .map((sg) => {
          const matching = scannedFiles.filter((f) => f.subGroup === sg);
          return {
            subGroup: sg,
            files: matching.length,
            lines: matching.reduce((acc, f) => acc + f.lines, 0),
            bytes: matching.reduce((acc, f) => acc + f.bytes, 0),
          };
        })
        .filter((s) => s.files > 0);

      const scriptLines = Object.entries(pkgScripts)
        .map(([k, v]) => `- \`npm run ${k}\`: \`${v}\``)
        .join('\n');

      // Build Section 2: Complete Module & Export Map
      const moduleGroupsForExportMap: Array<{ label: string; subGroups: string[] }> = [
        { label: 'Frontend UI Components (`src/components`)', subGroups: ['src/components', 'src'] },
        { label: 'Frontend Utilities, Math & Types (`src/utils`, `src/types`)', subGroups: ['src/utils', 'src/types'] },
        { label: 'Studio Audio & Lyrics Subsystem (`src/audio`)', subGroups: ['src/audio'] },
        { label: 'Backend Search, QA Fusion & Classifier Engines (`server/search`)', subGroups: ['server/search'] },
        { label: 'Backend Routes, Services & Cache (`server/routes`, `server/services`, `root`)', subGroups: ['server/routes', 'server/services', 'root'] },
        { label: 'Electron Desktop Shell & IPC (`electron`)', subGroups: ['electron'] },
      ];

      const exportMapSections: string[] = [];
      if (detailMode === 'full') {
        for (const grp of moduleGroupsForExportMap) {
          const codeFiles = scannedFiles
            .filter(
              (f) =>
                grp.subGroups.includes(f.subGroup) &&
                codeExportExtensions.has(path.extname(f.relPath).toLowerCase())
            )
            .sort((a, b) => a.relPath.localeCompare(b.relPath));
          if (codeFiles.length === 0) continue;

          exportMapSections.push(`### ${grp.label}`);
          exportMapSections.push(`| Module Path | Lines | Size (KB) | Top Exported Symbols (up to 8) |`);
          exportMapSections.push(`| :--- | ---: | ---: | :--- |`);
          for (const cf of codeFiles) {
            const exportsLabel =
              cf.exports.length > 0
                ? cf.exports.map((s) => `\`${s}\``).join(', ')
                : '*(Entry / Side-effect / Internal module)*';
            exportMapSections.push(
              `| \`${cf.relPath}\` | ${cf.lines.toLocaleString()} | ${(cf.bytes / 1024).toFixed(1)} | ${exportsLabel} |`
            );
          }
          exportMapSections.push(``);
        }
      } else {
        const topCodeFiles = scannedFiles
          .filter((f) => codeExportExtensions.has(path.extname(f.relPath).toLowerCase()))
          .sort((a, b) => b.lines - a.lines)
          .slice(0, 12);
        exportMapSections.push(`### Core Code Modules (Top 12 by Line Count — Compact Mode)`);
        exportMapSections.push(`| Module Path | Lines | Size (KB) | Top Exported Symbols |`);
        exportMapSections.push(`| :--- | ---: | ---: | :--- |`);
        for (const cf of topCodeFiles) {
          const exportsLabel =
            cf.exports.length > 0
              ? cf.exports.slice(0, 5).map((s) => `\`${s}\``).join(', ')
              : '*(Entry module)*';
          exportMapSections.push(
            `| \`${cf.relPath}\` | ${cf.lines.toLocaleString()} | ${(cf.bytes / 1024).toFixed(1)} | ${exportsLabel} |`
          );
        }
        exportMapSections.push(``);
      }

      // Build Section 3: Live Express Route Table
      const routeTableRows = parsedRoutes.map(
        (r) =>
          `| \`${r.method}\` | \`${r.routePath}\` | \`${r.sourceFile}\` | ${r.handlerContext} |`
      );

      // Build Section 4: Live Electron Architecture & IPC Table
      const ipcTableRows: string[] = [];
      for (const h of ipcMainHandlers) {
        const preloadMatch = preloadExposedMethods.find((p) =>
          p.target.includes(h.channel)
        );
        ipcTableRows.push(
          `| \`${h.channel}\` | \`electron/main.cjs:L${h.line}\` | \`${preloadMatch ? preloadMatch.prop : 'ipcRenderer.invoke'}\` | Native OS dialog / batch media reader / Recycle Bin trash handler |`
        );
      }
      for (const p of preloadExposedMethods) {
        if (!ipcMainHandlers.some((h) => p.target.includes(h.channel))) {
          ipcTableRows.push(
            `| *(preload synchronous bridge)* | \`electron/preload.cjs\` | \`${p.prop}\` | \`${p.target}\` |`
          );
        }
      }

      const markdownLines: string[] = [
        `# Person Trace — Executive Code Dossier (${detailMode.toUpperCase()})`,
        ``,
        `- **Generated At**: \`${generatedAt}\``,
        `- **Application**: \`${pkgName}\` (v\`${pkgVersion}\`)`,
        `- **Dossier Detail Mode**: \`${detailMode}\` (\`?detail=${detailMode}\`)`,
        `- **Node / OS Runtime**: Node \`${process.version}\` on \`${process.platform}/${process.arch}\` (PID \`${process.pid}\`)`,
        `- **Frontend & Desktop Stack**: React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + D3.js v7 + Express 4 + Electron`,
        `- **Key-Safety Guarantee**: Zero raw credentials or secret values included (boolean \`configured\` flags only).`,
        ``,
        `---`,
        ``,
        `## 1. Header & Workspace Telemetry`,
        ``,
        `| Directory / Scope | Tracked Files | Total Lines | Size (KB) | Share of Lines |`,
        `| :--- | ---: | ---: | ---: | ---: |`,
        `| \`src/\` (Frontend UI, Forensics, Audio, Types) | ${dirStats.src.files} | ${dirStats.src.lines.toLocaleString()} | ${(dirStats.src.bytes / 1024).toFixed(1)} KB | ${((dirStats.src.lines / Math.max(1, totalLines)) * 100).toFixed(1)}% |`,
        `| \`server/\` (Search, QA Fusion, Classifier, Cache) | ${dirStats.server.files} | ${dirStats.server.lines.toLocaleString()} | ${(dirStats.server.bytes / 1024).toFixed(1)} KB | ${((dirStats.server.lines / Math.max(1, totalLines)) * 100).toFixed(1)}% |`,
        `| \`electron/\` (Desktop Main Process, Preload, IPC) | ${dirStats.electron.files} | ${dirStats.electron.lines.toLocaleString()} | ${(dirStats.electron.bytes / 1024).toFixed(1)} KB | ${((dirStats.electron.lines / Math.max(1, totalLines)) * 100).toFixed(1)}% |`,
        `| \`root\` (\`server.ts\`, configs, HTML entry) | ${dirStats.root.files} | ${dirStats.root.lines.toLocaleString()} | ${(dirStats.root.bytes / 1024).toFixed(1)} KB | ${((dirStats.root.lines / Math.max(1, totalLines)) * 100).toFixed(1)}% |`,
        `| **Total Tracked Codebase** | **${totalFiles}** | **${totalLines.toLocaleString()}** | **${(totalBytes / 1024).toFixed(1)} KB** | **100.0%** |`,
        ``,
        `### Subsystem Breakdown by Directory Group`,
        `| Subsystem Directory Group | Files | Lines | Size (KB) |`,
        `| :--- | ---: | ---: | ---: |`,
        ...subGroupStats.map(
          (s) =>
            `| \`${s.subGroup}\` | ${s.files} | ${s.lines.toLocaleString()} | ${(s.bytes / 1024).toFixed(1)} KB |`
        ),
        ``,
        `### Build, Verification & Packaging Scripts (\`package.json\`)`,
        scriptLines || '- Standard Vite + Express + Electron build scripts',
        ``,
        `---`,
        ``,
        `## 2. Complete Module & Export Map (Dynamic Disk Introspection)`,
        ``,
        ...exportMapSections,
        `---`,
        ``,
        `## 3. Live Express Route Table (${parsedRoutes.length} Endpoints Parsed from Source)`,
        ``,
        `| HTTP Method | Route Path | Source Location | Handler / Subsystem Context |`,
        `| :--- | :--- | :--- | :--- |`,
        ...routeTableRows,
        ``,
        `---`,
        ``,
        `## 4. Live Electron Architecture & IPC Table (\`electron/main.cjs\` & \`electron/preload.cjs\`)`,
        ``,
        `- **Localhost Port Binding**: ${
          usesDynamicFindFreePort
            ? 'Dynamic free port via `findFreePort()` (`net.createServer().listen(0, "127.0.0.1")`)'
            : 'Static localhost port'
        } with \`/api/health\` readiness polling (interval: \`${
          healthPollIntervalMatch?.[1] || '80'
        }ms\`, timeout: \`${healthPollTimeoutMatch?.[1] || '15000'}ms\`).`,
        `- **BrowserWindow & \`<webview>\` Security Settings**: \`${webPreferencesFlags.join(', ')}\`; \`will-attach-webview\` strips preload & enforces \`nodeIntegration: false, contextIsolation: true\`; \`did-attach-webview\` blocks non-HTTP(S) navigation.`,
        `- **Allowed Companion Window Targets (\`COMPANION_WINDOW_NAMES\`)**: ${
          companionWindowNames.length > 0
            ? companionWindowNames.map((n) => `\`${n}\``).join(', ')
            : '`persontrace_google_companion`, `persontrace_browser_window`'
        }.`,
        `- **Native File I/O Safety Limits**: \`MAX_IPC_FILE_BYTES = ${
          maxIpcBytesMatch?.[1]?.trim() || '512 MB'
        }\`, \`FOLDER_READ_CONCURRENCY = ${folderConcurrencyMatch?.[1] || '8'}\`.`,
        ``,
        `### Registered Electron IPC Channels & Preload Bridge (\`window.persontraceDesktop\`)`,
        `| IPC Channel / Bridge | Defined At | Renderer Exposure | Capability |`,
        `| :--- | :--- | :--- | :--- |`,
        ...ipcTableRows,
        ``,
        `---`,
        ``,
        `## 5. Tab-to-Endpoint & Client Storage Matrix`,
        ``,
        `| Workspace Tab / Modal | Primary Component(s) | Backend Endpoints Invoked | Client Persistence (\`localStorage\` / \`IndexedDB\`) |`,
        `| :--- | :--- | :--- | :--- |`,
        `| **Reverse Video Search** | \`src/App.tsx\`, \`ResultsDashboard.tsx\`, \`SourceDistributionChart.tsx\` | \`POST /api/trace\`, \`POST /api/search/gemini\`, \`POST /api/search/lens-frame\`, \`POST /api/upload-temp-image\` | \`persontrace_autosave_session_v1\`, \`persontrace_history_v1\`, \`persontrace_local_search_cache_v1\` |`,
        `| **Reverse Image Search** | \`ReverseImageSearchPanel.tsx\`, \`CropModal.tsx\`, \`CompareModal.tsx\` | \`POST /api/search/image-origin\`, \`POST /api/search/gemini\`, \`POST /api/search/lens-frame\`, \`GET /api/image-proxy\` | \`persontrace_image_session_history_v1\`, \`persontrace_local_search_cache_v1\` |`,
        `| **Search Engine (Describe & Match)** | \`DescriptionSearchPanel.tsx\`, \`SearchFilterToolbar.tsx\`, \`SearchResultGrid.tsx\` | \`POST /api/search/describe\`, \`GET /api/preview-resolve\`, \`GET /api/reader-view\` | \`persontrace_describe_seen_urls_v1\`, \`persontrace_search_provider_v1\`, \`persontrace_custom_boost_domains_v1\` |`,
        `| **Person Trace Search (Quick Tab)** | \`GoogleQuickTab.tsx\`, \`GoogleQuickHistoryDrawer.tsx\`, \`SearchVideoPreviewModal.tsx\`, \`SearchWebReaderModal.tsx\` | \`POST /api/quick-search\`, \`GET /api/preview-resolve\`, \`GET /api/reader-view\` | \`persontrace_quick_history_v1\`, \`persontrace_quick_tab_state_v1\`, \`persontrace_custom_blocked_domains_v1\` |`,
        `| **File Tools (Dedup & Quality)** | \`FileToolsTab.tsx\`, \`DuplicateImagesPanel.tsx\`, \`DuplicateVideosPanel.tsx\`, \`QualityAndBatchPanel.tsx\` | Electron IPC \`persontrace:pick-image-folder\`, \`persontrace:trash-files\` (or browser File API) | IndexedDB \`persontrace_file_scan_db\` (\`fileScanStorage.ts\`) |`,
        `| **Studio Settings & Cache** | \`SettingsDrawer.tsx\`, \`GeminiQuotaStatusCard.tsx\` | \`GET/POST /api/config/searxng\`, \`POST /api/searxng/test\`, \`GET/POST /api/config/serpapi\`, \`GET/POST/DELETE /api/cache/*\`, \`GET /api/codebase/dossier\` | \`persontrace_global_safe_mode_v1\`, \`persontrace_searxng_url_v1\`, \`persontrace_serpapi_key_v1\`, \`persontrace_serper_key_v1\` |`,
        `| **Songs (258-Track Studio Player)** | \`SettingsDrawer.tsx\`, \`src/utils/pdfExporter.ts\` | \`ALL /api/audio/stream/:trackId\`, \`POST /api/audio/retry-version\`, \`GET /api/audio/lyrics\` | \`persontrace_music_player_state_v1\`, \`persontrace_lyrics_offset_v1\` |`,
        `| **Diagnostics & Architecture** | \`CodebaseDetailsView.tsx\` | \`GET /api/codebase/telemetry\`, \`GET /api/codebase/dossier\` | Compile-time Vite \`import.meta.glob\` + live disk sync |`,
        ``,
        `---`,
        ``,
        `## 6. Search, Video Classification & Safety Execution Pipeline`,
        ``,
        `### Step-by-Step Search & Media Pipeline (\`server/search/*\`)`,
        `1. **Intent & Category Router (\`intentRouter.ts\`)**: Classifies queries into \`general\`, \`anime\`, \`movies_tv\`, \`gaming\`, \`music\`, \`social\`, or \`unfiltered\` (routing explicit adult queries with \`safeSearchOff === true\` to \`unfiltered\` before \`anime\`).`,
        `2. **Person Trace Quick Search (\`quickSearch.ts\` & \`freeProviders.ts\`)**:`,
        `   - **Web (\`tab: 'all'\`)**: Parallel fan-out across SearXNG (\`categories=general\`), Direct DuckDuckGo HTML scraper (\`fetchDirectDuckDuckGoWeb\`), and Direct Reddit JSON search (\`fetchDirectRedditSearch\`).`,
        `   - **Images (\`tab: 'images'\`)**: Direct DuckDuckGo \`i.js\` image search (\`vqd\` token flow) + parallel SearXNG \`categories=images\` enrichment + query-angle rotation + unfiltered hygiene filter dropping unmoderated doujin/booru scan domains and generator-ad screenshot pages.`,
        `   - **Videos (\`tab: 'videos'\`)**: Parallel fan-out across SearXNG (\`categories=videos\`), Direct DuckDuckGo \`v.js\` videos (\`fetchDuckDuckGoVideos\` with \`-site:youtube.com -site:tiktok.com -site:x.com -site:twitter.com -site:dailymotion.com\` in unfiltered mode, automatic fallback if \`< 5\` items return, and supplementary cursor/companion batching whenever \`< 10\` sharp video cards survive), YouTube Data API v3 (\`fetchYouTubeDataApiVideos\` with 5-min \`nextPageToken\` cache), and Reddit video posts.`,
        `3. **4-Stage QA Fusion Engine (\`qaEngine.ts\`)**:`,
        `   - **Stage 1 (Threat & Safety Shield)**: Enforces \`isBlockedByPermanentMinorSafetyGuard\`, \`isBlockedByPermanentAbuseGuard\`, malware/ad-bait blocklists, title+slug+domain keyword overlap, and Global Safe Mode NSFW filtering.`,
        `   - **Stage 2 (Consensus Deduplication)**: Merges canonical URLs & normalized title slugs across engines, tracking \`enginesMatched\`, \`consensusCount\`, and \`qaVerified\` (\`>= 2\` hits).`,
        `   - **Stage 3 (Quality & Playability Scoring)**: Computes \`qaScore\` (1–99) weighting keyword coverage, multi-engine consensus (+20), verified HD thumbnail (+18), and native video embed/duration (+10).`,
        `   - **Stage 4 (Domain Diversity & Platform Caps)**: Enforces soft domain caps and limits \`dailymotion.com\` to max 2 per page in unfiltered mode.`,
        `4. **Dedicated Video Classifier (\`videoClassifier.ts\`)**:`,
        `   - Evaluates 5 rules: (1) Permanent Minor & Abuse Guards, (2) Title/Slug/Non-Social-Domain Match Origin check + non-video comic/manga (\`xlecx.one\`, \`nhentai\`, \`hitomi\`, \`komikcast\`) & social Discord/OF/bot spam drop (\`x.com\`, \`twitter.com\`, \`tiktok.com\`), (3) Commentary/reaction clickbait demotion (\`-55\` unfiltered / \`-15\` SFW), (4) Unfiltered dedicated video host boost (\`+40\`), and (5) Blurred thumbnail flagging (\`thumbNeedsReplacement: true\`).`,
        `   - **Vision Minor-Safety Filter (\`filterSuspiciousThumbnailsWithVision\`)**: When \`safeSearchOff && GEMINI_API_KEY\`, concurrently fetches top 12 candidate thumbnail images (1500ms timeout, max 250KB) and passes them as \`inlineData\` image parts to \`gemini-3.1-flash-lite-preview\` for pixel inspection (3500ms timeout, fail-open).`,
        `5. **Thumbnail Enricher & Post-Enrichment Ranking (\`resultEnricher.ts\` & \`quickSearch.ts\`)**:`,
        `   - \`enrichMissingThumbnails\` scrapes target video pages for \`og:image\`, \`twitter:image\`, or \`<video poster>\` while preserving fallback thumbnails on HTTP 403/timeout.`,
        `   - Any video whose thumbnail remains an unreplaced \`encrypted-tbn*.gstatic.com\` or blurry low-res blob after enrichment receives a \`-45\` sort/QA score penalty and is filtered out whenever \`>= 8\` sharp thumbnails exist on the page.`,
        `6. **Description Search, Hybrid Trace & In-App Preview/Reader (\`descriptionSearch.ts\`, \`imageOriginPipeline.ts\`, \`pipeline.ts\`, \`readerView.ts\`, \`readerView.ts\`)**:`,
        `   - \`descriptionSearch.ts\` synthesizes multi-angle queries across SearXNG, Serper.dev, and SerpApi with QA Fusion and structured dossier generation.`,
        `   - \`pipeline.ts\` (\`POST /api/trace\`) & \`imageOriginPipeline.ts\` run 64-bit dHash keyframe clustering, black-bar stripping, Tier-0 fingerprint cache lookup, Serper/SerpApi Google Lens + optional Yandex visual search, and Gemini multimodal grounding.`,
        `   - \`readerView.ts\` & \`readerView.ts\` provide SSRF-guarded native video stream/embed resolution and Readability + DOMPurify clean article extraction.`,
        ``,
        `### Multi-Layer Safety & Security Architecture`,
        `- **Global Safe Mode**: Defaults to \`ON\` (\`localStorage['persontrace_global_safe_mode_v1'] !== 'false'\`), synchronized across tabs via \`persontrace-safe-mode-changed\`, and requires server-verified admin passcode authorization (\`POST /api/auth/verify\`) to disable.`,
        `- **Permanent Non-Bypassable Minor/CSAM & Abuse Guards**: \`isBlockedByPermanentMinorSafetyGuard\` and \`isBlockedByPermanentAbuseGuard\` are always active regardless of Global Safe Mode, blocking English, romaji, CJK (\`ロリ\`, \`ショタ\`, \`幼女\`, \`少女\`, \`ちび\`, etc.), and under-18 age patterns (\`\\b([1-9]|1[0-7])\\s*(yo|y/o|yr|year old)\\b\`).`,
        `- **Malware & SSRF Guards**: \`UNTRUSTED_MEDIA_DOMAINS\` blocks ad-ware/redirect hosts; \`readerView.ts\` and \`readerView.ts\` reject private, loopback (\`127.0.0.0/8\`, \`::1\`), link-local (\`169.254.0.0/16\`), and non-HTTP(S) targets.`,
        ``,
        `---`,
        ``,
        `## 7. Environment Flags & Live Cache Telemetry`,
        ``,
        `### Environment & Provider Configuration Flags (Key-Safe Booleans Only)`,
        `| Environment / Runtime Setting | Status / Value | Notes |`,
        `| :--- | :--- | :--- |`,
        `| \`SEARXNG_URL\` (Server Env) | \`configured: ${envFlags.SEARXNG_URL}\` | Optional server-level SearXNG base URL override |`,
        `| \`ACTIVE_SEARXNG_INSTANCE\` | \`configured: ${envFlags.ACTIVE_SEARXNG_INSTANCE}\` (\`${activeSearxngUrl}\`) | Active SearXNG endpoint used for 0-credit multi-engine fan-out |`,
        `| \`YOUTUBE_API_KEY\` | \`configured: ${envFlags.YOUTUBE_API_KEY}\` | YouTube Data API v3 (\`search.list\` + \`videos.list\`) |`,
        `| \`GEMINI_API_KEY\` | \`configured: ${envFlags.GEMINI_API_KEY}\` | Gemini Multimodal Detective & Vision Safety Batch Filter |`,
        `| \`SERPER_API_KEY\` | \`configured: ${envFlags.SERPER_API_KEY}\` | Serper.dev Google Web/Videos/Images/Lens provider |`,
        `| \`SERPAPI_KEY\` | \`configured: ${envFlags.SERPAPI_KEY}\` | SerpApi Google Lens & Yandex visual search provider |`,
        `| \`IMGBB_API_KEY\` | \`configured: ${envFlags.IMGBB_API_KEY}\` | Optional ephemeral image host for reverse visual lookup |`,
        `| \`descriptionProvider\` | \`${searxngPrefs.descriptionProvider}\` | Active routing mode (\`auto\` / \`searxng\` / \`serper\` / \`serpapi\`) |`,
        `| \`enableYandex\` | \`${Boolean(serpPrefs.enableYandex)}\` | Secondary Yandex visual index toggle (default \`false\` to save credits) |`,
        ``,
        `### Build-Versioned LRU Cache Telemetry (\`globalCacheManager.getStatus()\`)`,
        `- **Current Build Version**: \`v${cacheStatus.currentBuildVersion}\``,
        `- **LRU Capacity & Utilization**: \`${cacheStatus.totalEntries} / ${cacheStatus.maxEntries}\` entries (\`${((cacheStatus.memoryUsageBytesEstimate || 0) / 1024).toFixed(1)} KB\` estimated in-memory footprint)`,
        `- **Entry Provenance Breakdown**: \`${cacheStatus.activeEntriesCount}\` active-build entries, \`${cacheStatus.legacyEntriesCount}\` legacy-build entries`,
        `- **Seed & Disk Persistence**: \`data/seed-cache.json\` pre-seeded + debounced atomic write-back on cache mutations`,
        ``,
      ];

      const markdown = markdownLines.join('\n');
      const lineCount = markdown.split(/\r?\n/).length;
      const charCount = markdown.length;
      const sizeBytes = Buffer.byteLength(markdown, 'utf-8');

      res.json({
        ok: true,
        detail: detailMode,
        generatedAt,
        filename,
        lineCount,
        charCount,
        sizeBytes,
        markdown,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to generate Executive Code Dossier';
      res.status(500).json({ ok: false, error: message });
    }
  });
}
