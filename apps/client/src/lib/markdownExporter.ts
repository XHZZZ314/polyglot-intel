import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import type {
  DossierRow,
  ExportMarkdownResponse,
  StudyArticleRow,
  ThesisCardRow,
} from "@polyglot-intel/contracts";
import { exportDossierMarkdownApi } from "./api";
import { USER_ID } from "./supabase";

export interface ExportMarkdownResult extends ExportMarkdownResponse {
  mode: "server" | "offline_download";
  nativeSavedPath?: string;
}

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_SLUG_LENGTH = 96;
const YAML_PLAIN_UNSAFE =
  /^[-?:,\[\]{}#&*!|>'"%@`~]|^\s|\s$|:\s|:$|\s#|---|^(true|false|yes|no|on|off|null|~)$/i;
const YAML_NUMERIC_LIKE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function sanitizeSingleLine(value?: string | null, fallback = ""): string {
  const clean = (value ?? "")
    .replace(/[\r\n\t\u000b\u000c\u0085\u2028\u2029]+/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (clean) return clean;
  if (!fallback) return "";
  return sanitizeSingleLine(fallback, "");
}

export function sanitizeYamlScalar(
  value?: string | null,
  fallback = ""
): string {
  const clean = sanitizeSingleLine(value, fallback);
  if (!clean) return '""';
  if (
    YAML_PLAIN_UNSAFE.test(clean) ||
    YAML_NUMERIC_LIKE.test(clean) ||
    /["\\]/.test(clean)
  ) {
    return JSON.stringify(clean);
  }
  return clean;
}

export function sanitizeDossierSlug(rawSlug?: string | null): string {
  const stripped = (rawSlug ?? "")
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, "")
    .trim();

  const normalized = stripped
    .replace(/[/\\:*?"<>|.]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-{2,}/g, "-");

  let trimmed = normalized.replace(/^[.\-_\s]+|[.\-_\s]+$/g, "");

  if (trimmed.length > MAX_SLUG_LENGTH) {
    trimmed = trimmed
      .slice(0, MAX_SLUG_LENGTH)
      .replace(/^[.\-_\s]+|[.\-_\s]+$/g, "");
  }

  if (WINDOWS_RESERVED_NAMES.test(trimmed)) {
    return `dossier-${trimmed.toLowerCase()}`;
  }

  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes(".")
  ) {
    return "dossier";
  }

  return trimmed;
}

export function buildDossierMarkdown(
  dossier: DossierRow,
  thesisCards: ThesisCardRow[],
  articlesById?: Record<string, StudyArticleRow>
): string {
  const exportedAt = new Date().toISOString();
  const safeSlug = sanitizeDossierSlug(dossier.slug);
  const cleanTitle = sanitizeSingleLine(dossier.title, safeSlug);
  const safeSynthesis = (dossier.evolving_synthesis ?? "").trim();

  const lines: string[] = [
    "---",
    `title: ${sanitizeYamlScalar(cleanTitle, safeSlug)}`,
    `domain: ${sanitizeYamlScalar(dossier.domain, "general")}`,
    `slug: ${sanitizeYamlScalar(safeSlug, "dossier")}`,
    `dossier_id: ${sanitizeYamlScalar(dossier.id, "dossier")}`,
    `updated_at: ${sanitizeYamlScalar(dossier.updated_at, exportedAt)}`,
    `exported_at: ${sanitizeYamlScalar(exportedAt)}`,
    "---",
    "",
    `# ${cleanTitle}`,
    "",
    `- Dossier Link: [[${safeSlug}]]`,
    "",
  ];

  if (safeSynthesis) {
    lines.push("## Evolving Synthesis", "", safeSynthesis, "");
  }

  lines.push("## Thesis Cards", "");

  for (const card of thesisCards) {
    const articleRef = card.source_article_id?.trim() || "article";
    const anchorRef = card.paragraph_anchor?.trim() || "p1";
    const linkedArticle = card.source_article_id
      ? articlesById?.[card.source_article_id]
      : undefined;
    const articleSuffix = linkedArticle ? ` (${linkedArticle.title})` : "";

    lines.push(`### ${card.core_claim}`);
    lines.push(`- Dossier: [[${safeSlug}]]`);
    lines.push(`- Source: [[${articleRef}#${anchorRef}]]${articleSuffix}`);

    const dominoes = Array.isArray(card.causal_dominoes)
      ? card.causal_dominoes
          .filter(
            (dom): dom is string =>
              typeof dom === "string" && dom.trim().length > 0
          )
          .map((dom) => dom.trim())
      : [];
    if (dominoes.length > 0) {
      lines.push("- Causal Dominoes:");
      for (const dom of dominoes) {
        lines.push(`  - -> ${dom}`);
      }
    }

    const steelman = card.counter_steelman?.trim();
    if (steelman) {
      lines.push(`- Counter Steelman: ${steelman}`);
    }

    const expressions = Array.isArray(card.key_foreign_expressions)
      ? card.key_foreign_expressions.filter(
          (expr): expr is string =>
            typeof expr === "string" && expr.trim().length > 0
        )
      : [];
    if (expressions.length > 0) {
      const links = expressions.map((expr) => `[[${expr.trim()}]]`).join(", ");
      lines.push(`- Key Foreign Expressions: ${links}`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

export function downloadMarkdownFile(filename: string, markdown: string): boolean {
  if (
    typeof document === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }

  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } finally {
    if (typeof URL.revokeObjectURL === "function") {
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revocation errors if already released
        }
      }, 1000);
    }
  }
}

export async function copyMarkdownToClipboard(
  markdown: string
): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(markdown);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document !== "undefined" && document.body) {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = markdown;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.top = "-9999px";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return Boolean(copied);
    } catch {
      return false;
    }
  }
  return false;
}

export async function shareMarkdownContent(
  title: string,
  markdown: string
): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function"
  ) {
    try {
      await navigator.share({ title, text: markdown });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function writeNativeMarkdownFile(
  fileName: string,
  markdown: string
): Promise<string | undefined> {
  if (!Capacitor.isNativePlatform()) return undefined;
  try {
    const docsPath = `PolyglotIntel/${fileName}`;
    await Filesystem.writeFile({
      path: docsPath,
      data: markdown,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    return `Documents/${docsPath}`;
  } catch {
    try {
      const dataPath = `vault_export/${fileName}`;
      await Filesystem.writeFile({
        path: dataPath,
        data: markdown,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
        recursive: true,
      });
      return `AppData/${dataPath}`;
    } catch {
      return undefined;
    }
  }
}

export async function exportDossierMarkdown(
  dossier: DossierRow,
  thesisCards: ThesisCardRow[],
  options: {
    articlesById?: Record<string, StudyArticleRow>;
    userId?: string;
    isOffline?: boolean;
    apiExport?: (
      dossierId: string,
      userId?: string
    ) => Promise<ExportMarkdownResponse>;
  } = {}
): Promise<ExportMarkdownResult> {
  const userId = options.userId ?? USER_ID;
  const apiFn = options.apiExport ?? exportDossierMarkdownApi;

  if (!options.isOffline) {
    try {
      const res = await apiFn(dossier.id, userId);
      return {
        ...res,
        mode: "server",
      };
    } catch {
      // Fall through cleanly to offline client Markdown download fallback
    }
  }

  const markdown = buildDossierMarkdown(
    dossier,
    thesisCards,
    options.articlesById
  );
  const safeSlug = sanitizeDossierSlug(dossier.slug);
  const fileName = `${safeSlug}.md`;
  const nativeSavedPath = await writeNativeMarkdownFile(fileName, markdown);
  if (!Capacitor.isNativePlatform()) {
    downloadMarkdownFile(fileName, markdown);
  }

  return {
    file_path: `vault_export/${fileName}`,
    markdown,
    exported_md_at: new Date().toISOString(),
    mode: "offline_download",
    nativeSavedPath,
  };
}
