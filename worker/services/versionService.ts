const parseVersionAndChangelog = async (assets: Fetcher) => {
  let currentVersion = "1.0";
  const announcements: Array<{
    version: string;
    date: string;
    items: Array<{ type: string; description: string }>;
  }> = [];

  try {
    const versionRes = await assets.fetch("https://assets/VERSION");
    if (versionRes.ok) {
      currentVersion = (await versionRes.text()).trim();
    }
  } catch {
    // Ignore file read errors in runtime.
  }

  try {
    const changelogRes = await assets.fetch("https://assets/CHANGELOG.md");
    if (changelogRes.ok) {
      const content = await changelogRes.text();
      const versionBlocks = content.split(/(?=^## \[)/m).filter((block) => block.trim());

      for (const block of versionBlocks) {
        const headerMatch = block.match(/^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})/);
        if (!headerMatch) continue;
        const version = headerMatch[1];
        const date = headerMatch[2];
        const items: Array<{ type: string; description: string }> = [];

        const typeMap: Record<string, string> = {
          Added: "feature",
          Changed: "improvement",
          Fixed: "fix",
          Removed: "removed",
          Security: "security"
        };

        const sections = block.split(/^### /m).slice(1);
        for (const section of sections) {
          const lines = section.split("\n");
          const sectionName = lines[0].trim();
          const type = typeMap[sectionName];
          if (!type) continue;
          for (let i = 1; i < lines.length; i += 1) {
            const line = lines[i].trim();
            if (line.startsWith("-") && !line.match(/^-+$/)) {
              const description = line.substring(1).trim();
              if (description && !description.startsWith("<!--")) {
                items.push({ type, description });
              }
            }
          }
        }

        if (items.length > 0) {
          announcements.push({ version, date, items });
        }
      }
    }
  } catch {
    // Ignore parse errors to keep API available.
  }

  return { current: currentVersion, announcements };
};

const createVersionService = ({ assets, cacheTtlMs = 60000 }: { assets: Fetcher; cacheTtlMs?: number }) => {
  let cached: Awaited<ReturnType<typeof parseVersionAndChangelog>> | null = null;
  let cachedAt = 0;

  const getVersionInfo = async () => {
    const now = Date.now();
    if (!cached || now - cachedAt > cacheTtlMs) {
      cached = await parseVersionAndChangelog(assets);
      cachedAt = now;
    }
    return cached;
  };

  return { getVersionInfo };
};

export { createVersionService };
